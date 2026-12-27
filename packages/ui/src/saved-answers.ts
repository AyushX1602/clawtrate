import type { BridgeResultByType, ClawtrateState, HelloStamp } from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { wordsOf } from "./cards/first-words.ts";
import { botListStamp } from "./stamp.ts";

type Page = BridgeResultByType["readSavedAnswers"];
type Answer = Page["answers"][number];
type Saved = Page & {
  stamp: HelloStamp;
  deletion: number | undefined;
  listed: ReadonlyMap<string, ReadonlySet<string>>;
  pages: number;
  selected?: Answer;
  busy?: "listing" | "refreshing" | "reading" | "removing";
  error?: string;
};

export function savedViewer({ connection, discovery }: ClawtrateState) {
  return (
    connection.savedAnswers !== undefined &&
    !connection.saved &&
    connection.scopes.includes("read") &&
    botListStamp(connection, discovery) !== null
  );
}

// Keep the words only while Search is idle on this connection. The opening read and each
// press replace the pending view, so a late reply can't restore a previous selection.
export function useSavedAnswers(state: ClawtrateState, idle: boolean) {
  const bridge = useBridge();
  const { gatewayId, target, hello, canOperate, savedAnswers: deletion } = state.connection;
  const show = idle && savedViewer(state);
  const stamp = useMemo(
    () => (show ? { gatewayId, target, hello } : null),
    [show, gatewayId, target, hello],
  );
  const [view, setView] = useState<Saved | null>(null);

  const listed = useMemo(
    () =>
      new Map(
        (show ? state.bots : []).map(({ id }) => [
          id,
          new Set(state.tasksByBot[id]?.map((task) => task.key)),
        ]),
      ),
    [show, state.bots, state.tasksByBot],
  );
  if (view && view.stamp !== stamp) setView(null);
  // Settled tasks have no row in the shell. Only a fresh read can rule out a deletion there.
  else if (
    view &&
    ((view.deletion !== deletion && (view.busy === "listing" || view.busy === "refreshing")) ||
      view.answers.some(({ botId, taskId }) => {
        const live = listed.get(botId)?.has(taskId);
        return (
          live !== view.listed.get(botId)?.has(taskId) || (!live && view.deletion !== deletion)
        );
      }))
  ) {
    setView({
      stamp: view.stamp,
      deletion,
      listed,
      answers: [],
      next: null,
      pages: view.pages,
      busy: "refreshing",
      ...(view.selected && { selected: view.selected }),
    });
  }

  useEffect(() => {
    if (view?.busy !== "listing" && view?.busy !== "refreshing") return;
    const { busy, selected, ...list } = view;
    let current = true;
    const readPages = async () => {
      const answers = [...list.answers];
      let next = list.next;
      const wanted = busy === "refreshing" ? Math.max(1, list.pages) : 1;
      let kept: Answer | undefined;
      // A new save can push the open answer onto the next page. Look one page past
      // the list, without scanning the rest of the person's saves for a deleted answer.
      for (let i = 0; i < wanted || (i === wanted && selected && !kept); i++) {
        const page = await bridge.invoke({
          type: "readSavedAnswers",
          stamp: list.stamp,
          ...(next && { after: next }),
        });
        if (!current) return;
        if (selected && page.answers.some((answer) => answer.saveId === selected.saveId))
          kept = selected;
        if (i === wanted && !kept) break;
        list.pages = busy === "refreshing" ? i + 1 : list.pages + 1;
        // A private preview lives only in this list, outside the folded cards' cache.
        for (const answer of page.answers) {
          const line = wordsOf(answer.text) || answer.text.trim().split("\n", 1)[0]!.trim();
          answers.push({ ...answer, text: line });
        }
        next = page.next;
        if (!next) break;
      }
      setView((now) =>
        now === view ? { ...list, answers, next, ...(kept && { selected: kept }) } : now,
      );
    };
    void readPages().catch(() => {
      const pages = busy === "listing" ? view.pages : 0;
      if (current)
        setView((now) =>
          now === view ? { ...list, pages, error: "Couldn't load saved answers." } : now,
        );
    });
    return () => {
      current = false;
    };
  }, [bridge, view]);

  if (!stamp) return null;
  if (view?.stamp !== stamp)
    return {
      open: () =>
        setView({ stamp, deletion, listed, answers: [], next: null, pages: 0, busy: "listing" }),
    };
  const { answers, next, selected, pages } = view;
  const list = { stamp, deletion, listed, pages, answers, next };
  const read = (messageId?: string, more?: Answer) => {
    if (view.busy === "removing") return;
    if (!messageId) {
      if (!view.busy) setView({ ...list, busy: "listing" });
      return;
    }
    const pending: Saved = {
      ...list,
      busy: "reading",
      ...(more && { selected: more }),
    };
    setView(pending);
    const done = (change: Partial<Saved>) =>
      setView((now) => (now === pending ? { ...list, ...change } : now));
    void bridge
      .invoke({
        type: "readSavedAnswers",
        stamp,
        messageId,
        ...(more && { offset: more.nextOffset }),
      })
      .then(
        (page) => {
          const answer = page.answers.find((each) => each.messageId === messageId);
          if (answer && !more) done({ selected: answer });
          else if (answer && more && answer.saveId === more.saveId)
            done({ selected: { ...answer, text: more.text + answer.text } });
          else if (answer) done({ error: "This answer was saved again. Open it to refresh." });
          else
            done({
              answers: answers.filter((each) => each.messageId !== messageId),
              error: "This answer is no longer saved here.",
            });
        },
        () =>
          done(
            more
              ? { selected: more, error: "Couldn't load more of this answer." }
              : { error: "Couldn't load saved answers." },
          ),
      );
  };

  const remove = () => {
    if (!selected || view.busy) return;
    const pending: Saved = { ...list, busy: "removing" };
    setView(pending);
    void bridge
      .invoke({
        type: "saveAnswer",
        stamp,
        messageId: selected.messageId,
        saved: false,
        saveId: selected.saveId,
      })
      .then(
        () =>
          setView((now) =>
            now === pending
              ? {
                  ...list,
                  answers: answers.filter((each) => each.messageId !== selected.messageId),
                }
              : now,
          ),
        () =>
          setView((now) =>
            now === pending
              ? { ...list, error: "Couldn't remove this answer. Open it to refresh." }
              : now,
          ),
      );
  };
  return {
    ...view,
    read,
    back: () => setView(list),
    remove: canOperate ? remove : null,
  };
}
