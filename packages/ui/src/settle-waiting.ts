import { type BridgeResultByType, type ClawtrateBridge, type GatewayStamp } from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, storeAgain } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";
import { takeBackWaiting } from "./take-back-waiting.ts";

/** Each waiting message back in the draft kept for `key`, as Edit puts one there. */
export async function takeBackBeforeSettling(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  key: string,
  stamp: GatewayStamp,
  asked: BridgeResultByType["waitingToSettle"],
): Promise<void> {
  const { gatewayId } = stamp;
  const scope = `engine:${gatewayId}`;
  const place = { gatewayId, taskKey: key, sessionId: key };
  await takeBackWaiting(bridge, key, stamp, asked, async (command) => {
    await editWaiting(
      bridge,
      command,
      (back) => keepEdit(scope, key, { ...back, id: command.messageId }, back),
      (back) => keepTakenBack(scope, place, back, back),
    );
    storeAgain(draftHome(`${scope}|${key}`), place);
  });
}
