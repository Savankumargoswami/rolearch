// Equal-opportunity questions (gender, race, veteran status, disability, orientation): Rolearch never guesses these.
// The rule is kept here in code, not left to the AI's instructions: without an answer the member gave themselves, the
// only answer that may go in is one that declines to say. Used by lib/extension-answers.ts.

export type SelfIdKind = "race" | "gender" | "veteran" | "disability" | "orientation" | "age";

const KINDS: [SelfIdKind, RegExp][] = [
  ["orientation", /sexual orientation|lgbt|lesbian|\bgay\b|bisexual|transgender|\bqueer\b/i],
  ["race", /\brace\b|\bracial|ethnic|hispanic|latin[oax]\b/i],
  ["gender", /\bgender\b|\bsex\b|pronoun/i],
  ["veteran", /veteran|military (service|status)|armed forces/i],
  ["disability", /disabilit|\bdisabled\b/i],
  ["age", /\b(your|current) age\b|\bage (range|group)\b|how old/i],
];
const RACE_OPTIONS = /caucasian|african[- ]american|pacific islander|alaska native|hispanic/i;
const DECLINES = /(do not|don.?t|not) (wish|want|care) to|prefer not|decline|rather not|choose not|not to (say|answer|disclose|identify|specify)|no answer/i;

/** Which of these a question asks about, from its words or (for "Which categories describe you?") its choices. */
export function selfIdKind(label: string, options: string[] = []): SelfIdKind | null {
  for (const [kind, re] of KINDS) if (re.test(label)) return kind;
  return options.filter((o) => RACE_OPTIONS.test(o)).length >= 2 ? "race" : null;
}

/** The answers that may be given: the AI's own when the member has answered this before, else only "I'd rather not say". */
export function selfIdAnswer(options: string[], picked: string[], known: boolean): string[] {
  if (known) return picked;
  const decline = options.find((o) => DECLINES.test(o));
  return decline ? [decline] : [];
}
