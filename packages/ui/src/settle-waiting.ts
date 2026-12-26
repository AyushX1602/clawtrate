import {
  ActiveRunError,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, storeAgain } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";

/** Edit prepends to the draft. Take the newest first, one confirmed removal at a time. */
export async function takeBackBeforeSettling(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  key: string,
  stamp: GatewayStamp,
  asked: BridgeResultByType["waitingToSettle"],
): Promise<void> {
  const { gatewayId } = stamp;
  const read = () => bridge.invoke({ type: "waitingToSettle", key, stamp });
  // An older engine cannot guard the write. Check the open chat again at confirmation.
  if (asked.older && (await read()).count !== 0) throw new ActiveRunError();
  const scope = `engine:${gatewayId}`;
  const place = { gatewayId, taskKey: key, sessionId: key };
  let waiting = asked;
  for (let left = asked.count; left > 0; left--) {
    if (!waiting.last || waiting.count !== left) throw new ActiveRunError();
    const messageId = waiting.last;
    await editWaiting(
      bridge,
      { type: "takeBackMessage", key, messageId, replyQuotes: true, settling: stamp },
      (back) => keepEdit(scope, key, { ...back, id: messageId }, back),
      (back) => keepTakenBack(scope, place, back, back),
    );
    storeAgain(draftHome(`${scope}|${key}`), place);
    if (left > 1) waiting = await read();
  }
}
