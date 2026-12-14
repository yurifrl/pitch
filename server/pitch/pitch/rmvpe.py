"""RMVPE: a salience model for vocal pitch, and the f0 line it decodes to.

Ported from Dream-High/RMVPE (Apache-2.0, see `LICENSE-RMVPE`), whose repository
carries the training code and the architecture but no weights. The module and
attribute names are kept identical to the reference checkpoint's key names, so
`load_state_dict` needs no translation table: `unet.encoder.layers.0.conv.0...`
here is `unet.encoder.layers.0.conv.0...` in the file.

Two differences from the reference code, both deliberate:

- The mel filterbank is built in numpy instead of through librosa. It is the
  same HTK mel with slaney area normalisation, and `test_rmvpe.py` pins it
  against librosa's output to within float32 rounding, which keeps numba and
  scipy out of the image.
- Only what inference uses is here. No training code, no ONNX path, no half
  precision, no timbre filter (the published checkpoint has no `unet.tf.*`
  keys, so a model with that module would not load).

The math is unchanged: mel -> DeepUnet -> 3x128 -> BiGRU(384->256) -> 360
sigmoid bins, twenty cents apart from 1997.38 cents, decoded to hertz around the
strongest bin.
"""

from __future__ import annotations

import numpy as np
import torch
import torch.nn as nn

SAMPLE_RATE = 16000
HOP_LENGTH = 160  # 10 ms frames
HOP_MS = 10  # what one HOP_LENGTH step of audio is worth in time
N_FFT = 1024
WIN_LENGTH = 1024
N_MELS = 128
MEL_FMIN = 30.0
MEL_FMAX = 8000.0
N_CLASS = 360
MEL_CLAMP = 1e-5
CENTS_OFFSET = 1997.3794084376191


def mel_basis(sample_rate: int = SAMPLE_RATE, n_fft: int = N_FFT, n_mels: int = N_MELS,
              fmin: float = MEL_FMIN, fmax: float = MEL_FMAX) -> np.ndarray:
    """HTK mel filterbank with slaney area normalisation, as librosa builds it."""
    hz = np.linspace(0.0, sample_rate / 2.0, n_fft // 2 + 1)

    def to_mel(frequencies: np.ndarray) -> np.ndarray:
        return 2595.0 * np.log10(1.0 + frequencies / 700.0)

    def to_hz(mels: np.ndarray) -> np.ndarray:
        return 700.0 * (10.0 ** (mels / 2595.0) - 1.0)

    mel_points = np.linspace(to_mel(fmin), to_mel(fmax), n_mels + 2)
    hz_points = to_hz(mel_points)
    lower = hz_points[:-2, None]
    centre = hz_points[1:-1, None]
    upper = hz_points[2:, None]
    rising = (hz[None, :] - lower) / np.maximum(centre - lower, np.finfo(float).eps)
    falling = (upper - hz[None, :]) / np.maximum(upper - centre, np.finfo(float).eps)
    weights = np.maximum(0.0, np.minimum(rising, falling))
    # Slaney's area normalisation: each triangle covers the same area.
    widths = hz_points[2:] - hz_points[:-2]
    weights *= (2.0 / np.maximum(widths, np.finfo(float).eps))[:, None]
    return weights.astype(np.float32)


class MelSpectrogram(nn.Module):
    """Magnitude STFT through the mel basis, then a natural log."""

    def __init__(self) -> None:
        super().__init__()
        self.register_buffer("basis", torch.from_numpy(mel_basis()))
        self.register_buffer("window", torch.hann_window(WIN_LENGTH))

    def forward(self, audio: torch.Tensor) -> torch.Tensor:
        """(batch, samples) in [-1, 1] -> (batch, n_mels, frames)."""
        spectrum = torch.stft(
            audio,
            n_fft=N_FFT,
            hop_length=HOP_LENGTH,
            win_length=WIN_LENGTH,
            window=self.window,
            center=True,
            return_complex=True,
        )
        magnitude = torch.sqrt(spectrum.real.pow(2) + spectrum.imag.pow(2))
        mel = torch.matmul(self.basis, magnitude)
        return torch.log(torch.clamp(mel, min=MEL_CLAMP))


class BiGRU(nn.Module):
    def __init__(self, input_features: int, hidden_features: int, num_layers: int) -> None:
        super().__init__()
        self.gru = nn.GRU(input_features, hidden_features, num_layers=num_layers,
                          batch_first=True, bidirectional=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.gru(x)[0]


class ConvBlockRes(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, momentum: float = 0.01) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(in_channels, out_channels, (3, 3), (1, 1), (1, 1), bias=False),
            nn.BatchNorm2d(out_channels, momentum=momentum),
            nn.ReLU(),
            nn.Conv2d(out_channels, out_channels, (3, 3), (1, 1), (1, 1), bias=False),
            nn.BatchNorm2d(out_channels, momentum=momentum),
            nn.ReLU(),
        )
        if in_channels != out_channels:
            self.shortcut = nn.Conv2d(in_channels, out_channels, (1, 1))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if hasattr(self, "shortcut"):
            return self.conv(x) + self.shortcut(x)
        return self.conv(x) + x


class ResEncoderBlock(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, kernel_size: tuple[int, int] | None,
                 n_blocks: int = 1, momentum: float = 0.01) -> None:
        super().__init__()
        self.conv = nn.ModuleList([ConvBlockRes(in_channels, out_channels, momentum)])
        for _ in range(n_blocks - 1):
            self.conv.append(ConvBlockRes(out_channels, out_channels, momentum))
        self.kernel_size = kernel_size
        if kernel_size is not None:
            self.pool = nn.AvgPool2d(kernel_size=kernel_size)

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor] | torch.Tensor:
        for conv in self.conv:
            x = conv(x)
        if self.kernel_size is not None:
            return x, self.pool(x)
        return x


class Encoder(nn.Module):
    def __init__(self, in_channels: int, in_size: int, n_encoders: int,
                 kernel_size: tuple[int, int], n_blocks: int, out_channels: int = 16,
                 momentum: float = 0.01) -> None:
        super().__init__()
        self.bn = nn.BatchNorm2d(in_channels, momentum=momentum)
        self.layers = nn.ModuleList()
        for _ in range(n_encoders):
            self.layers.append(ResEncoderBlock(in_channels, out_channels, kernel_size,
                                              n_blocks, momentum))
            in_channels = out_channels
            out_channels *= 2
            in_size //= 2
        self.out_channel = out_channels

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, list[torch.Tensor]]:
        concat_tensors: list[torch.Tensor] = []
        x = self.bn(x)
        for layer in self.layers:
            pooled, x = layer(x)
            concat_tensors.append(pooled)
        return x, concat_tensors


class Intermediate(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, n_inters: int, n_blocks: int,
                 momentum: float = 0.01) -> None:
        super().__init__()
        self.layers = nn.ModuleList([ResEncoderBlock(in_channels, out_channels, None,
                                                    n_blocks, momentum)])
        for _ in range(n_inters - 1):
            self.layers.append(ResEncoderBlock(out_channels, out_channels, None,
                                               n_blocks, momentum))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        for layer in self.layers:
            x = layer(x)
        return x


class ResDecoderBlock(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, stride: tuple[int, int],
                 n_blocks: int = 1, momentum: float = 0.01) -> None:
        super().__init__()
        out_padding = (0, 1) if stride == (1, 2) else (1, 1)
        self.conv1 = nn.Sequential(
            nn.ConvTranspose2d(in_channels, out_channels, (3, 3), stride, (1, 1),
                               output_padding=out_padding, bias=False),
            nn.BatchNorm2d(out_channels, momentum=momentum),
            nn.ReLU(),
        )
        self.conv2 = nn.ModuleList([ConvBlockRes(out_channels * 2, out_channels, momentum)])
        for _ in range(n_blocks - 1):
            self.conv2.append(ConvBlockRes(out_channels, out_channels, momentum))

    def forward(self, x: torch.Tensor, concat_tensor: torch.Tensor) -> torch.Tensor:
        x = torch.cat((self.conv1(x), concat_tensor), dim=1)
        for conv in self.conv2:
            x = conv(x)
        return x


class Decoder(nn.Module):
    def __init__(self, in_channels: int, n_decoders: int, stride: tuple[int, int],
                 n_blocks: int, momentum: float = 0.01) -> None:
        super().__init__()
        self.layers = nn.ModuleList()
        for _ in range(n_decoders):
            out_channels = in_channels // 2
            self.layers.append(ResDecoderBlock(in_channels, out_channels, stride,
                                               n_blocks, momentum))
            in_channels = out_channels

    def forward(self, x: torch.Tensor, concat_tensors: list[torch.Tensor]) -> torch.Tensor:
        for index, layer in enumerate(self.layers):
            x = layer(x, concat_tensors[-1 - index])
        return x


class DeepUnet(nn.Module):
    def __init__(self, kernel_size: tuple[int, int], n_blocks: int, en_de_layers: int = 5,
                 inter_layers: int = 4, in_channels: int = 1, en_out_channels: int = 16) -> None:
        super().__init__()
        self.encoder = Encoder(in_channels, N_MELS, en_de_layers, kernel_size, n_blocks,
                               en_out_channels)
        self.intermediate = Intermediate(self.encoder.out_channel // 2,
                                         self.encoder.out_channel, inter_layers, n_blocks)
        self.decoder = Decoder(self.encoder.out_channel, en_de_layers, kernel_size, n_blocks)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x, concat_tensors = self.encoder(x)
        x = self.intermediate(x)
        return self.decoder(x, concat_tensors)


class E2E(nn.Module):
    """The network the checkpoint describes: mel in, 360 salience bins out."""

    def __init__(self, n_blocks: int = 4, n_gru: int = 1,
                 kernel_size: tuple[int, int] = (2, 2)) -> None:
        super().__init__()
        self.mel = MelSpectrogram()
        self.unet = DeepUnet(kernel_size, n_blocks)
        self.cnn = nn.Conv2d(16, 3, (3, 3), padding=(1, 1))
        self.fc = nn.Sequential(
            BiGRU(3 * N_MELS, 256, n_gru),
            nn.Linear(512, N_CLASS),
            nn.Dropout(0.25),
            nn.Sigmoid(),
        )

    def forward(self, mel: torch.Tensor) -> torch.Tensor:
        """(batch, n_mels, frames) -> (batch, frames, N_CLASS)."""
        x = mel.transpose(-1, -2).unsqueeze(1)
        x = self.cnn(self.unet(x)).transpose(1, 2).flatten(-2)
        return self.fc(x)


def cents_mapping() -> np.ndarray:
    """The cents each of the 360 bins stands for."""
    return np.linspace(0.0, 7180.0, N_CLASS) + CENTS_OFFSET


def salience_to_frames(salience: np.ndarray, threshold: float) -> np.ndarray:
    """(frames, N_CLASS) salience -> (frames, 2) of hertz and confidence.

    A frame is voiced when its strongest bin beats `threshold`; its pitch is the
    salience-weighted centre of the four bins either side, which is finer than
    the twenty cents between bins. The sentinel the reference decoder uses for
    "unvoiced" is kept: zero hertz, with the confidence that decided it.
    """
    if salience.ndim != 2 or salience.shape[1] != N_CLASS:
        raise ValueError(f"expected (frames, {N_CLASS}) salience, got {salience.shape}")
    cents = cents_mapping()
    frames = np.zeros((salience.shape[0], 2), dtype=np.float32)
    for index, row in enumerate(salience):
        peak = int(np.argmax(row))
        confidence = float(row[peak])
        frames[index, 1] = confidence
        if confidence <= threshold:
            continue
        start = max(0, peak - 4)
        stop = min(N_CLASS, peak + 5)
        local = row[start:stop]
        weight = float(np.sum(local))
        if weight <= 0.0:
            continue
        weighted_cents = float(np.sum(local * cents[start:stop])) / weight
        frames[index, 0] = 10.0 * 2.0 ** (weighted_cents / 1200.0)
    return frames


# How a song is cut for the model: 30.72 s windows, each run with 2.56 s of the
# song on either side. Both are multiples of 32 frames, the network's stride.
WINDOW_FRAMES = 3072
CONTEXT_FRAMES = 256


class Estimator:
    """The loaded model, and the two steps that turn samples into frames."""

    def __init__(self, model: E2E, device: torch.device) -> None:
        self.model = model.eval().to(device)
        self.device = device

    @staticmethod
    def load(path: str, device: torch.device) -> "Estimator":
        if not torch.cuda.is_available() and device.type == "cuda":
            raise RuntimeError("PITCH_DEVICE=cuda but host sees no CUDA device")
        state = torch.load(path, map_location="cpu", weights_only=True)
        model = E2E()
        missing, unexpected = model.load_state_dict(state, strict=False)
        # The filterbank and the Hann window are computed, never trained, so the
        # checkpoint does not carry them. Anything else missing or unexpected is
        # a different checkpoint, and must not load as if it were this one.
        allowed_missing = {"mel.basis", "mel.window"}
        if unexpected or set(missing) - allowed_missing:
            raise RuntimeError(
                f"{path} is not an RMVPE checkpoint: "
                f"missing {sorted(set(missing) - allowed_missing)}, unexpected {sorted(unexpected)}"
            )
        return Estimator(model, device)

    def frames(self, pcm: np.ndarray, threshold: float) -> np.ndarray:
        """Samples at 16 kHz -> (frames, 2) of hertz and confidence, 10 ms apart."""
        with torch.inference_mode():
            audio = torch.from_numpy(pcm).unsqueeze(0).to(self.device)
            mel = self.model.mel(audio)
            salience = self._salience(mel)
            return salience_to_frames(salience.float().cpu().numpy(), threshold)

    def _salience(self, mel: torch.Tensor) -> torch.Tensor:
        """
        The model over the song, a window at a time: (frames, classes).

        One pass over a whole song costs memory in proportion to its length
        (about 5 GB for five minutes), so a song is read in windows of
        WINDOW_FRAMES. Each window is run with CONTEXT_FRAMES of the song on
        either side, which the network sees and whose answers are thrown away,
        so the frames next to a seam are read with the same surroundings as any
        other. A song that fits in one window is one pass, exactly as before.
        """
        total = mel.shape[-1]
        parts: list[torch.Tensor] = []
        for start in range(0, total, WINDOW_FRAMES):
            stop = min(total, start + WINDOW_FRAMES)
            left = max(0, start - CONTEXT_FRAMES)
            right = min(total, stop + CONTEXT_FRAMES)
            window = mel[..., left:right]
            # The convolutions halve the frame axis five times and double it
            # back: pad to a multiple of 32 and keep the frames that were asked.
            padding = (32 - window.shape[-1] % 32) % 32
            if padding:
                window = torch.nn.functional.pad(window, (0, padding))
            salience = self.model(window)[0]
            parts.append(salience[start - left : stop - left])
        if not parts:
            return torch.zeros((0, N_CLASS), device=mel.device)
        return torch.cat(parts, dim=0)
