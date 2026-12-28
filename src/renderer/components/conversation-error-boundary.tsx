import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportConversationProblem } from "../diagnostics/conversation-problems";

interface ConversationErrorBoundaryProps {
  readonly sessionId: string;
  /** The item inside, unless this holds a larger part of the conversation. */
  readonly partId?: string;
  /** What the children show. A new version is tried again. */
  readonly version?: unknown;
  fallback(error: Error, retry: () => void): ReactNode;
  readonly children: ReactNode;
}

interface ConversationErrorBoundaryState {
  readonly error?: Error;
  readonly version?: unknown;
}

/** Keeps a rendering failure inside one item or one conversation. */
export class ConversationErrorBoundary extends Component<
  ConversationErrorBoundaryProps,
  ConversationErrorBoundaryState
> {
  state: ConversationErrorBoundaryState = { version: this.props.version };

  static getDerivedStateFromProps(
    { version }: ConversationErrorBoundaryProps,
    state: ConversationErrorBoundaryState,
  ): ConversationErrorBoundaryState | null {
    return version === state.version ? null : { error: undefined, version };
  }

  static getDerivedStateFromError(cause: unknown): ConversationErrorBoundaryState {
    return { error: cause instanceof Error ? cause : new Error(String(cause)) };
  }

  componentDidCatch(_error: Error, info: ErrorInfo) {
    const { sessionId, partId } = this.props;
    if (this.state.error)
      reportConversationProblem(this.state.error, {
        sessionId,
        partId,
        componentStack: info.componentStack ?? undefined,
      });
  }

  render() {
    const { error } = this.state;
    return error
      ? this.props.fallback(error, () => this.setState({ error: undefined }))
      : this.props.children;
  }
}
