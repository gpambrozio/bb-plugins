/**
 * Sends the captain's words from a card to the first mate, one send at a time (`./send-gate`), and brings its
 * chat into view once they have landed.
 */
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { useMateSender } from "./use-mate-sender";

export interface MateTeller {
  sending: boolean;
  tell: (text: string, onSent?: () => void) => void;
}

export function useTellMate(mateThreadId: string | null, onChanged: () => void): MateTeller {
  const mate = useMateSender();
  const navigate = useBbNavigate();
  return {
    sending: mate.sending,
    tell: (text, onSent) => {
      mate.ask(text, () => {
        toast.success("Sent to the first mate.");
        onSent?.();
        onChanged();
        if (mateThreadId !== null) navigate.toThread(mateThreadId);
      });
    },
  };
}
