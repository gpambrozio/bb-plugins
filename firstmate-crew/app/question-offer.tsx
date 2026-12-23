/**
 * "Ready for 3 questions?" with Yes and No, above the first mate's message box once a catch-up's summary is
 * written (`server/catchup.ts`). A composer banner rather than one of bb's question cards: a card would take
 * the message box's place, and Claude Code's own holds the first mate's turn. Every other thread gets nothing.
 */
import { experimental_useRpcQuery, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { useId, useState } from "react";

import { Button } from "../components/ui/button";
import type { rpcContract as RpcContract } from "../server";
import { rpcContract } from "../shared/contract";
import { reportError } from "./notify";

export function QuestionOffer() {
  const { scope } = useComposer();
  return scope?.kind === "thread" ? <ThreadQuestionOffer threadId={scope.threadId} /> : null;
}

function ThreadQuestionOffer({ threadId }: { threadId: string }) {
  const { data: offer } = experimental_useRpcQuery({ contract: rpcContract, method: "questions.offer", input: { threadId } });
  const rpc = useRpc<typeof RpcContract>();
  const promptId = useId();
  /** The offer answered here: gone at once, before the server's word of it comes back. */
  const [answered, setAnswered] = useState<number | null>(null);
  if (offer === undefined || offer === null || offer.id === answered) return null;

  function answer(id: number, yes: boolean): void {
    setAnswered(id);
    rpc.call("questions.answer", { id, yes }).catch((error: unknown) => {
      setAnswered(null);
      reportError(error);
    });
  }

  return (
    <div role="group" aria-labelledby={promptId} className="flex items-center gap-2 px-3 py-2 text-sm">
      <span id={promptId} className="min-w-0 flex-1 font-medium">
        Ready for {offer.count} {offer.count === 1 ? "question" : "questions"}?
      </span>
      <Button type="button" size="sm" aria-describedby={promptId} onClick={() => answer(offer.id, true)}>
        Yes
      </Button>
      <Button type="button" size="sm" variant="outline" aria-describedby={promptId} onClick={() => answer(offer.id, false)}>
        No
      </Button>
    </div>
  );
}