/**
 * A line for the captain's own words about a card, an answer to its hold or anything else, sent under the card's
 * id and title. The line is shut while a send is out: a landed send clears it and may bring the first mate's
 * thread into view, which unmounts a worker's panel, so words typed meanwhile would be lost either way.
 * Unsent words are kept under the card's id until they are sent (`./drafts`).
 */
import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { Textarea } from "../components/ui/textarea";
import { cn } from "../lib/utils";
import { useAutoGrow } from "./auto-grow";
import { useCardDraft } from "./drafts";
import { answerText } from "./format";
import { BODY, TAP } from "./sizes";

export function AnswerBox({
  subject,
  placeholder,
  sending,
  onSend,
}: {
  subject: { id: string; title: string };
  placeholder: string;
  sending: boolean;
  onSend: (text: string, onSent: () => void) => void;
}) {
  const [stored, store] = useCardDraft(subject.id, "answer");
  const text = stored?.text ?? "";
  const setText = (next: string) => store(next === "" ? null : { text: next });
  const answer = text.trim();
  const grow = useAutoGrow(text);

  return (
    <form
      className="flex items-end gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer === "" || sending) return;
        onSend(answerText(subject, answer), () => setText(""));
      }}
    >
      <Textarea
        ref={grow}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends, as a one-line box did; Shift+Enter starts a new line, and Enter that ends an IME
          // composition only picks the composed word.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        placeholder={placeholder}
        aria-label={`Answer for ${subject.id}`}
        disabled={sending}
        className={cn(BODY, "max-h-40 min-h-8 min-w-0 max-md:pointer-coarse:min-h-10 flex-1 resize-none overflow-y-auto bg-background py-1.5 max-md:pointer-coarse:text-base")}
      />
      <Button type="submit" size="sm" className={cn("shrink-0 px-2.5", TAP)} aria-label="Send" disabled={sending || answer === ""}>
        <Icon name="ArrowRight" />
      </Button>
    </form>
  );
}
