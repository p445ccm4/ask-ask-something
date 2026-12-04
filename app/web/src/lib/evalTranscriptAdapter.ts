import { prepareEvalMarkdown } from "./evalMarkdown.ts";
import type { ChatMessage, EvalTurnResult, PlaygroundTurn } from "./types.ts";

export type EvalTranscriptTurn = EvalTurnResult | PlaygroundTurn;

export interface TranscriptTurnMeta<T extends EvalTranscriptTurn = EvalTranscriptTurn> {
  turnIndex: number;
  turnNumber: number;
  turn: T;
}

/**
 * Resolve the canonical unified Expectation string for a turn.
 * If `turn.expected` is defined (including `""`), it is authoritative;
 * otherwise non-empty legacy `expected_answer` and `expected_behavior`
 * are joined with a blank line.
 */
export function getTurnExpectation(turn: EvalTranscriptTurn): string {
  if (typeof turn.expected === "string") {
    return turn.expected;
  }
  const ans = (turn.expected_answer || "").trim();
  const beh = (turn.expected_behavior || "").trim();
  if (ans && beh) return `${ans}\n\n${beh}`;
  return ans || beh;
}

/**
 * Count how many turns currently lack a non-empty Expectation.
 */
export function countMissingExpectations(
  turns: readonly EvalTranscriptTurn[]
): number {
  let missing = 0;
  for (const t of turns) {
    if (!getTurnExpectation(t).trim()) {
      missing += 1;
    }
  }
  return missing;
}

/**
 * Map Eval Case turns or Playground turns into vendor `ChatMessage[]` pairs
 * (user message at even index, assistant message at odd index) plus a metadata
 * lookup array aligned by message index.
 *
 * Notice: Expectation draft text and collapse state are intentionally NOT
 * embedded into `ChatMessage` objects so editing an expectation in a side
 * comment card never mutates `messages[]` or triggers a scroll reset in
 * `<MessageList>`.
 */
export function turnsToChatMessages<T extends EvalTranscriptTurn>(
  turns: readonly T[]
): {
  messages: ChatMessage[];
  metaByMsgIndex: Array<TranscriptTurnMeta<T>>;
} {
  const messages: ChatMessage[] = [];
  const metaByMsgIndex: Array<TranscriptTurnMeta<T>> = [];

  turns.forEach((turn, turnIndex) => {
    const turnNumber = turn.turn || turnIndex + 1;
    const isStreaming = "streaming" in turn ? Boolean(turn.streaming) : false;
    const turnErr =
      ("error" in turn ? turn.error : undefined) || turn.raw_response?.error;
    const rawText = turn.raw_response?.text || "";
    const normalizedText = rawText
      ? isStreaming
        ? rawText
        : prepareEvalMarkdown(rawText)
      : "";

    const userMsg: ChatMessage = {
      role: "user",
      content: turn.question || "",
    };
    const assistantMsg: ChatMessage = {
      role: "assistant",
      content: normalizedText,
      tool_events: turn.raw_response?.tool_events,
      streaming: isStreaming,
      error: turnErr || undefined,
    };

    const meta: TranscriptTurnMeta<T> = {
      turnIndex,
      turnNumber,
      turn,
    };

    messages.push(userMsg, assistantMsg);
    metaByMsgIndex.push(meta, meta);
  });

  return { messages, metaByMsgIndex };
}
