import { isHeldFileList } from "./kept-files.ts";
import { isKeptSend } from "./kept-sends.ts";

/**
 * Tells of each change to what this page keeps in the browser's storage, whichever code makes it:
 * a draft, a message on its way, a setting. The desktop app then has it written to the disk
 * (`typedOnDisk` in apps/desktop/src/main/typed-on-disk.ts). A message leaving its box and changes
 * to the list of files kept on this device can't wait for a pause in typing. At the next start the
 * app removes local copies that no draft or message names.
 */
export function followStorageWrites(tell: (atOnce: boolean) => void): void {
  // On the prototype: a function set on the storage itself would be kept there as an item.
  const kept = Storage.prototype;
  const { setItem, removeItem } = kept;
  kept.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    if (this === localStorage) tell(isKeptSend(key) || isHeldFileList(key));
  };
  kept.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    if (this === localStorage) tell(isHeldFileList(key));
  };
}
