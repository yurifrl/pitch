/**
 * The mocks' line icons, path for path, drawn with react-native-svg. Each takes
 * a size and a colour; the stroke width scales the way the mock's does.
 */

import { useEffect, useRef } from "react";
import { Animated, Easing, Platform } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";

import { color as palette } from "./theme";

export interface IconProps {
  size?: number;
  color?: string;
  /** The stroke in the 24-unit box; the mocks use 2.4 to 4.1. */
  weight?: number;
}

/** The 24-unit line-icon frame every icon here is drawn in. */
export function Line({ size = 18, color = palette.ink, weight = 2.4, children }: IconProps & { children: React.ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </Svg>
  );
}

export const GearIcon = (p: IconProps) => (
  <Line {...p}>
    <Circle cx="12" cy="12" r="3.2" />
    <Path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3 5.5 5.5" />
  </Line>
);

export const PlusIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M12 5v14M5 12h14" />
  </Line>
);

export const PulseIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M3 12h2l2-6 3 13 3-10 2 5 2-2h4" />
  </Line>
);

export const CloseIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M6 6l12 12M18 6 6 18" />
  </Line>
);

export const BackIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M15 5 8 12l7 7" />
  </Line>
);

export const ChevronIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m9 6 6 6-6 6" />
  </Line>
);

export const SearchIcon = (p: IconProps) => (
  <Line {...p}>
    <Circle cx="10.5" cy="10.5" r="6.5" />
    <Path d="m15.5 15.5 4 4" />
  </Line>
);

export const LinkIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <Path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Line>
);

export const MusicIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M9 18V5l10-2v13" />
    <Circle cx="6.5" cy="18" r="2.5" />
    <Circle cx="16.5" cy="16" r="2.5" />
  </Line>
);

export const CheckIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m5 12.5 4.5 4.5L19 7.5" />
  </Line>
);

export const ClockIcon = (p: IconProps) => (
  <Line {...p}>
    <Circle cx="12" cy="12" r="8.5" />
    <Path d="M12 7.5V12l3 2" />
  </Line>
);

export const KeyIcon = (p: IconProps) => (
  <Line {...p}>
    <Circle cx="8" cy="14" r="4" />
    <Path d="m11 11 9-9M17 5l2.5 2.5M15 7l2 2" />
  </Line>
);

export const SparkIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M12 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7Z" />
  </Line>
);

export const ServerIcon = (p: IconProps) => (
  <Line {...p}>
    <Rect x="3.5" y="4" width="17" height="6.5" rx="2" />
    <Rect x="3.5" y="13.5" width="17" height="6.5" rx="2" />
    <Path d="M7.5 7.25h.01M7.5 16.75h.01" />
  </Line>
);

export const LockIcon = (p: IconProps) => (
  <Line {...p}>
    <Rect x="5" y="10.5" width="14" height="10" rx="2.5" />
    <Path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
  </Line>
);

export const DiskIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z" />
    <Path d="M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
  </Line>
);

export const TrashIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5" />
  </Line>
);

export const AlertIcon = (p: IconProps) => (
  <Line {...p}>
    <Circle cx="12" cy="12" r="8.5" />
    <Path d="M12 7.5v5M12 16.2h.01" />
  </Line>
);

export const ResetIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M4.5 9.5a8 8 0 1 1 .2 5.5" />
    <Path d="M3.5 4.5v5h5" />
  </Line>
);

export const BluetoothIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m7 7 10 10-5 4V3l5 4L7 17" />
  </Line>
);

export const HeadphonesIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M4 15v-3a8 8 0 0 1 16 0v3" />
    <Rect x="3" y="14" width="4.5" height="7" rx="2" />
    <Rect x="16.5" y="14" width="4.5" height="7" rx="2" />
  </Line>
);

/** The cream play buttons' two faces (the meter, the singing screen), filled. */
export const PauseIcon = ({ size = 22, color = palette.onCur }: { size?: number; color?: string }) => (
  <Svg width={(size * 20) / 22} height={size} viewBox="0 0 20 22">
    <Rect x="2" y="1" width="5.5" height="20" rx="2" fill={color} />
    <Rect x="12.5" y="1" width="5.5" height="20" rx="2" fill={color} />
  </Svg>
);

export const PlayIcon = ({ size = 22, color = palette.onCur }: { size?: number; color?: string }) => (
  <Svg width={size} height={size} viewBox="0 0 22 22">
    <Path d="M6 2.8v16.4a1.2 1.2 0 0 0 1.8 1l13-8.2a1.2 1.2 0 0 0 0-2L7.8 1.8A1.2 1.2 0 0 0 6 2.8Z" fill={color} />
  </Svg>
);

/** The mocks' spinner: a faint ring with a quarter arc that turns. */
export function Spinner({ size = 22, color = palette.voice }: { size?: number; color?: string }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: Platform.OS !== "web" }));
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ width: size, height: size, transform: [{ rotate }] }}>
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx="12" cy="12" r="9" stroke="rgba(92,200,255,0.2)" strokeWidth={2.4} fill="none" />
        <Path d="M12 3a9 9 0 0 1 9 9" stroke={color} strokeWidth={2.4} fill="none" strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/** The loop arrow of the singing controls and the results' loop buttons: the reset arrow. */
export const LoopIcon = ResetIcon;

export const EyeOffIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M3 3l18 18" />
    <Path d="M10.6 5.2A9.8 9.8 0 0 1 12 5c5 0 9 5 9 7 0 .8-.7 2.2-2 3.6M6.4 6.6C4.3 8 3 10.3 3 12c0 2 4 7 9 7 1.6 0 3.1-.5 4.4-1.2" />
    <Path d="M9.9 10a3 3 0 0 0 4.1 4.1" />
  </Line>
);

export const EyeIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M3 12c0-2 4-7 9-7s9 5 9 7-4 7-9 7-9-5-9-7Z" />
    <Circle cx="12" cy="12" r="3" />
  </Line>
);

/** Up and down: the octave control. */
export const OctaveIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m7 9 5-5 5 5M7 15l5 5 5-5" />
  </Line>
);

/** A keyboard: three white keys and the two black ones between them, for the piano version. */
export const PianoIcon = (p: IconProps) => (
  <Line {...p}>
    <Rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <Path d="M9.2 13.5v6M14.8 13.5v6" />
    <Rect x="7.6" y="4.5" width="3.2" height="9" rx="0.8" fill={p.color ?? palette.ink} />
    <Rect x="13.2" y="4.5" width="3.2" height="9" rx="0.8" fill={p.color ?? palette.ink} />
  </Line>
);
