/**
 * A stand-in for the `expo-file-system` module, enough of SDK 58's `Directory`,
 * `File` and `Paths` for `expo-fs.ts` to run under `bun test` behind the
 * `SongFs` port. It behaves as the native code does where the port depends on
 * it: `move` with `overwrite` removes the target first (iOS), a download error
 * carries the platform's message, and a crash can be staged between steps.
 */

export interface FakeDisk {
  readonly files: Map<string, string | Uint8Array>;
  readonly dirs: Set<string>;
  /** `Paths.availableDiskSpace`. */
  free: number;
  /** Answers `File.downloadFileAsync`: the bytes, or a throw as the platform would. */
  download: (url: string, options: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Uint8Array>;
  /** Every download's options, as passed. */
  readonly downloads: { url: string; signal: AbortSignal | undefined; headers: Record<string, string> | undefined }[];
  /** The next `move` removes its target and then dies, as an app killed mid-move. */
  crashNextMove: boolean;
  /** The next `write` puts half the text down and then dies. */
  crashNextWrite: boolean;
}

export function fakeExpoFileSystem() {
  const disk: FakeDisk = {
    files: new Map(),
    dirs: new Set(["doc"]),
    free: 10 * 1024 * 1024 * 1024,
    download: async () => new Uint8Array(10),
    downloads: [],
    crashNextMove: false,
    crashNextWrite: false,
  };

  const join = (parent: Directory | string, name: string | undefined) => {
    const base = typeof parent === "string" ? parent : parent.path;
    return name === undefined ? base : `${base}/${name}`;
  };

  class Directory {
    readonly path: string;
    constructor(parent: Directory | string, name?: string) {
      this.path = join(parent, name);
    }
    get name(): string {
      return this.path.split("/").at(-1) ?? "";
    }
    get uri(): string {
      return `file:///${this.path}/`;
    }
    get exists(): boolean {
      return disk.dirs.has(this.path);
    }
    create(_options?: unknown): void {
      const parts = this.path.split("/");
      for (let i = 1; i <= parts.length; i += 1) disk.dirs.add(parts.slice(0, i).join("/"));
    }
    delete(): void {
      for (const dir of [...disk.dirs]) if (dir === this.path || dir.startsWith(`${this.path}/`)) disk.dirs.delete(dir);
      for (const file of [...disk.files.keys()]) if (file.startsWith(`${this.path}/`)) disk.files.delete(file);
    }
    list(): (Directory | File)[] {
      const children: (Directory | File)[] = [];
      const direct = (path: string) => path.startsWith(`${this.path}/`) && !path.slice(this.path.length + 1).includes("/");
      for (const dir of disk.dirs) if (direct(dir)) children.push(new Directory(dir));
      for (const file of disk.files.keys()) if (direct(file)) children.push(new File(file));
      return children;
    }
  }

  class File {
    readonly path: string;
    constructor(parent: Directory | string, name?: string) {
      this.path = join(parent, name);
    }
    get name(): string {
      return this.path.split("/").at(-1) ?? "";
    }
    get uri(): string {
      return `file:///${this.path}`;
    }
    get exists(): boolean {
      return disk.files.has(this.path);
    }
    get size(): number {
      const value = disk.files.get(this.path);
      if (value === undefined) return 0;
      return typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength;
    }
    private parentExists(): boolean {
      return disk.dirs.has(this.path.split("/").slice(0, -1).join("/"));
    }
    create(): void {
      if (this.exists) throw new Error("file already exists");
      if (!this.parentExists()) throw new Error("the folder does not exist");
      disk.files.set(this.path, "");
    }
    async text(): Promise<string> {
      const value = disk.files.get(this.path);
      if (value === undefined) throw new Error("no such file");
      return typeof value === "string" ? value : new TextDecoder().decode(value);
    }
    async write(text: string): Promise<void> {
      if (!this.parentExists()) throw new Error("the folder does not exist");
      if (disk.crashNextWrite) {
        disk.crashNextWrite = false;
        disk.files.set(this.path, text.slice(0, Math.floor(text.length / 2)));
        throw new Error("killed mid-write");
      }
      disk.files.set(this.path, text);
    }
    async move(destination: File, options?: { overwrite?: boolean }): Promise<void> {
      const value = disk.files.get(this.path);
      if (value === undefined) throw new Error("no such file");
      if (destination.exists) {
        if (options?.overwrite !== true) throw new Error("destination already exists");
        disk.files.delete(destination.path);
      }
      if (disk.crashNextMove) {
        disk.crashNextMove = false;
        throw new Error("killed mid-move");
      }
      disk.files.delete(this.path);
      disk.files.set(destination.path, value);
    }
    delete(): void {
      if (!disk.files.delete(this.path)) throw new Error("no such file");
    }

    static async downloadFileAsync(
      url: string,
      destination: File,
      options: { headers?: Record<string, string>; idempotent?: boolean; signal?: AbortSignal } = {},
    ): Promise<File> {
      disk.downloads.push({ url, signal: options.signal, headers: options.headers });
      if (options.signal?.aborted === true) throw new DOMException("The operation was aborted.", "AbortError");
      if (destination.exists && options.idempotent !== true) throw new Error("DestinationAlreadyExists");
      const bytes = await disk.download(url, options);
      disk.files.set(destination.path, bytes);
      return destination;
    }
  }

  class Paths {
    static get document(): Directory {
      return new Directory("doc");
    }
    static get availableDiskSpace(): number {
      return disk.free;
    }
  }

  return { disk, module: { Directory, File, Paths } };
}
