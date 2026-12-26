/** Why a conversation cannot send what is written in its composer. */
export interface SubmitProblem {
  readonly message: string;
  /** The window already shows this beside the composer, so the composer does not repeat it. */
  readonly shown?: boolean;
}
