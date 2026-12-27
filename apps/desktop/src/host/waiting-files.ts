// The files added to a message in the app's window and not sent yet: in memory, and each on this
// device's disk too, so it is there again after the app ended.
import {
  AttachmentStore,
  attachmentInfoOf,
  MAX_PENDING_ATTACHMENTS,
  type AttachmentInfo,
  type BridgeCommand,
  type OutgoingAttachment,
  type StoredAttachments,
} from "@clawtrate/core";
import { ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";

/** Why a message doesn't go while a file of it on the disk can't be read; its name where known. */
const notReadNow = (name = "A file") => `${name} can't be read right now. Try again in a moment.`;
/** How long a file is kept on the disk, as words typed and not sent are. */
export const KEPT_FILE_MS = 30 * 24 * 60 * 60_000;
/** The ids this app makes, which name the files. The person's own name for one never does. */
const NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A write may be interrupted after the last byte but before the rename. */
const PART = ".part";

/** What stands ahead of a file's bytes, as one line. */
type Head = { info: AttachmentInfo; at: number; sha256: string; homeId?: string };
/** More than the longest such line: a name of 255 characters, each written as six. */
const MAX_HEAD_BYTES = 8_192;
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function parsed(line: string): Head | null {
  try {
    const head = JSON.parse(line) as Head;
    return typeof head.at === "number" ? { ...head, info: attachmentInfoOf(head.info) } : null;
  } catch {
    return null;
  }
}
/**
 * The file `id` at `path` and what it says it is; null for one that is damaged. Throws when it can't
 * be read.
 */
function headOf(path: string, id: string): { head: Head; from: number } | null {
  const file = openSync(path, "r");
  try {
    const start = Buffer.alloc(MAX_HEAD_BYTES);
    const from = 1 + start.subarray(0, readSync(file, start, 0, MAX_HEAD_BYTES, 0)).indexOf("\n");
    const { size } = fstatSync(file);
    const head = from === 0 ? null : parsed(start.toString("utf8", 0, from));
    return head?.info.id === id && size === from + head.info.sizeBytes ? { head, from } : null;
  } finally {
    closeSync(file);
  }
}

/** A complete copy has its own id, the expected length and the exact bytes that were saved. */
function wholeFile(path: string, id: string) {
  const found = headOf(path, id);
  if (!found || found.head.info.sizeBytes > ENGINE_ATTACHMENTS.ceiling.bytes) return null;
  const bytes = readFileSync(path).subarray(found.from);
  return digestOf(bytes) === found.head.sha256 ? { head: found.head, bytes } : null;
}
/**
 * Whether a file or folder that couldn't be read isn't there. Any other error says nothing of it:
 * another program, such as a virus scanner, can hold one for a moment.
 */
const isGone = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as { code?: string } | null)?.code ?? "");

type Held = NonNullable<ReturnType<AttachmentStore["held"]>>;
/** Whether a write failed as the disk, or the person's share of it, is used up. */
const isFull = (error: unknown) =>
  ["ENOSPC", "EDQUOT"].includes((error as { code?: string } | null)?.code ?? "");

/** The files kept in the folder `dir`, each whole under its id, with those there from before. */
function filesIn(dir: string) {
  const stored = new Map<string, { bytes: number; at: number; name?: string }>();
  // A temporary lock can keep a complete copy under its first name until the next start.
  const interrupted = new Set<string>();
  const nameOnDisk = (id: string) => (interrupted.has(id) ? id + PART : id);
  /** The one being written; null once it was let go meanwhile. */
  let writes: string | null = null;
  const remove = (name: string) => {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // The next start removes it: nothing names it any more.
    }
  };
  const forget = (id: string) => {
    if (writes === id) writes = null;
    stored.delete(id);
    if (NAME.test(id)) remove(nameOnDisk(id));
    interrupted.delete(id);
  };
  /** The folder holds no more than waits in memory at most. */
  const hasRoom = (bytes: number) => {
    let used = bytes;
    for (const each of stored.values()) used += each.bytes;
    return stored.size < MAX_PENDING_ATTACHMENTS && used <= ENGINE_ATTACHMENTS.maxTotalBytes;
  };
  /** What one from before takes up and when it was written; null for one that is damaged or gone. */
  const sizeUp = (id: string) => {
    const path = join(dir, nameOnDisk(id));
    try {
      const part = interrupted.has(id);
      if (part && !lstatSync(path).isFile()) return null;
      const head = (part ? wholeFile(path, id) : headOf(path, id))?.head;
      if (part && head) {
        renameSync(path, join(dir, id));
        interrupted.delete(id);
      }
      return head ? { bytes: head.info.sizeBytes, at: head.at, name: head.info.fileName } : null;
    } catch (error) {
      if (isGone(error)) return null;
    }
    // Not to be read just now, it is there all the same.
    try {
      const { size, mtimeMs } = statSync(path);
      return { bytes: size, at: mtimeMs };
    } catch (error) {
      return isGone(error) ? null : { bytes: 0, at: Date.now() };
    }
  };
  /** Whether the folder was read for those from before. */
  let looked = false;
  const look = () => {
    if (looked) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch (error) {
      if (!isGone(error)) return;
    }
    looked = true;
    const existing = new Set(names);
    for (const name of names) {
      const part = name.endsWith(PART);
      const id = part ? name.slice(0, -PART.length) : name;
      if (!NAME.test(id) || id === writes) continue;
      if (part && existing.has(id)) {
        remove(name);
        continue;
      }
      if (stored.has(id)) continue;
      if (part) interrupted.add(id);
      const there = sizeUp(id);
      if (there) stored.set(id, there);
      else forget(id);
    }
  };
  look();
  return {
    has(id: string) {
      look();
      return stored.has(id) || (!looked && NAME.test(id) && sizeUp(id) !== null);
    },
    /** The person's name for one, where it could be read. */
    nameOf: (id: string) => stored.get(id)?.name,
    forget,
    /** Writes one whole or not at all, and nothing else goes for it: "full" when the disk is. */
    async write({ info, content, homeId }: Held): Promise<"full" | void> {
      const { id } = info;
      if (stored.has(id) || !NAME.test(id) || !hasRoom(info.sizeBytes)) return;
      const path = join(dir, id);
      const letGo = () => writes !== id;
      writes = id;
      try {
        const bytes = Buffer.from(content, "base64");
        const at = Date.now();
        const head: Head = { info, at, sha256: digestOf(bytes), ...(homeId && { homeId }) };
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const part = await open(path + PART, "w", 0o600);
        try {
          await part.writeFile(`${JSON.stringify(head)}\n`);
          await part.writeFile(bytes);
          await part.sync();
        } finally {
          await part.close();
        }
        if (letGo()) return;
        await rename(path + PART, path);
        // Let go in that very moment, it goes from there.
        if (letGo()) remove(id);
        else stored.set(id, { bytes: info.sizeBytes, at, name: info.fileName });
      } catch (error) {
        // No room, or no such folder: it waits in memory alone.
        if (isFull(error)) return "full";
      } finally {
        writes = null;
        remove(id + PART);
      }
    },
    /** One as it was written; null for one that isn't, which goes, or can't be read just now. */
    read(id: string): Held | null {
      const path = join(dir, nameOnDisk(id));
      try {
        const found = wholeFile(path, id);
        if (found !== null) {
          const { info, homeId } = found.head;
          return { info, content: found.bytes.toString("base64"), ...(homeId && { homeId }) };
        }
      } catch (error) {
        if (!isGone(error)) return null;
      }
      forget(id);
      return null;
    },
    /** Removes all but those `named`, those a page has now (`held`) and any from too long ago. */
    sweep(named: readonly string[], held: (id: string) => boolean) {
      const since = Date.now() - KEPT_FILE_MS;
      look();
      for (const [id, { at }] of [...stored])
        // One a page has may not be named yet.
        if (!held(id) && (!named.includes(id) || at < since)) forget(id);
    },
  };
}

/**
 * Holds them with no time limit: each stays until it is sent, taken off or let go with its draft,
 * and what is left goes from memory with the page that added it (`releasePage`). One the page had
 * written to the disk (`store`) outlives that and the app: it is known by its id again, and read
 * back once a message needs it (`bring`).
 */
export class WindowFiles extends AttachmentStore {
  private disk: ReturnType<typeof filesIn> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor() {
    super({ newId: randomUUID, ...ENGINE_ATTACHMENTS, ttlMs: Infinity });
  }

  /** Keeps them in the folder `dir` too from now on. */
  keepIn(dir: string): void {
    this.disk = filesIn(dir);
  }

  /**
   * Writes these to the disk, one after another, and answers which are there by then, and which the
   * disk is too full for; null with no folder for any.
   */
  async store(ids: readonly string[]): Promise<StoredAttachments> {
    if (this.disk === null) return null;
    const full: string[] = [];
    const before = this.writing;
    this.writing = (async () => {
      await before;
      for (const id of ids) {
        const file = this.held(id);
        if (file && (await this.disk?.write(file)) === "full") full.push(id);
      }
    })();
    await this.writing;
    return { there: ids.filter((id) => this.disk?.has(id)), full };
  }

  /** Holds these in memory again for a message of `page`. One that is damaged is gone. */
  bring(ids: readonly string[], page: number): void {
    for (const id of ids) {
      if (!this.disk?.has(id) || this.held(id)) continue;
      const file = this.disk.read(id);
      if (file) this.holdAgain(file.info, file.content, file.homeId, page);
    }
  }

  /** As a page starts: what no draft and no kept message names (`named`) goes from the disk. */
  sweepDisk(named: readonly string[]): void {
    this.disk?.sweep(named, (id) => this.held(id) !== undefined);
  }

  override missing(ids: readonly string[]): string[] {
    return super.missing(ids).filter((id) => !this.disk?.has(id));
  }

  override renew(ids: readonly string[]): string[] {
    return super.renew(ids).filter((id) => !this.disk?.has(id));
  }

  /** One on the disk that couldn't be read just now (`bring`) isn't lost. */
  override get(ids: readonly string[]): OutgoingAttachment[] {
    const unread = super.missing(ids).find((id) => this.disk?.has(id));
    if (unread !== undefined) throw new Error(notReadNow(this.disk?.nameOf(unread)));
    return super.get(ids);
  }

  /** Sent, taken off or let go: from the disk as well. */
  override release(ids: readonly string[]): void {
    super.release(ids);
    for (const id of ids) this.disk?.forget(id);
  }
}

export const windowFiles = (): WindowFiles => new WindowFiles();

/**
 * Answers a window's word about the files it added, which this app holds whichever computer is in
 * use by now: that it still shows them, that they go to the disk too, which its drafts name as it
 * starts, or, with another computer in use than theirs (`elsewhere`), that it lets them go.
 * Undefined for anything else, which the session answers.
 */
export function answerWaitingFiles(
  command: BridgeCommand,
  store: AttachmentStore,
  elsewhere: (ids: readonly string[]) => boolean,
): { answer: string[] | undefined | null | Promise<StoredAttachments> } | undefined {
  switch (command.type) {
    case "keepAttachments":
      return { answer: store.renew(command.attachmentIds) };
    case "storeAttachments":
      return { answer: store instanceof WindowFiles ? store.store(command.attachmentIds) : null };
    case "sweepAttachments":
      if (store instanceof WindowFiles) store.sweepDisk(command.attachmentIds);
      return { answer: undefined };
    case "releaseAttachments":
      if (!elsewhere(command.attachmentIds)) return undefined;
      store.release(command.attachmentIds);
      return { answer: undefined };
    default:
      return undefined;
  }
}
