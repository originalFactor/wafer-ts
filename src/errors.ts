import type { ChallengeType, WaferResponse } from "./types";

/** Options accepted by the base WaferError constructor. */
export interface WaferErrorOptions {
  /** Machine-readable error code; defaults to "ERR_WAFER". */
  code?: string;
  /** Underlying error or reason preserved as Error.cause. */
  cause?: unknown;
}

/** Base error for all wafer-ts failures. */
export class WaferError extends Error {
  /** Machine-readable error code. */
  readonly code: string;

  constructor(message: string, options?: WaferErrorOptions) {
    super(
      message,
      options && options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "WaferError";
    this.code = options?.code ?? "ERR_WAFER";
  }
}

/** Options accepted by backend-unavailable errors. */
export interface BackendUnavailableErrorOptions {
  /** Underlying module load error, when available. */
  cause?: unknown;
}

/** Raised when an optional transport backend cannot be loaded. */
export class BackendUnavailableError extends WaferError {
  constructor(message: string, options?: BackendUnavailableErrorOptions) {
    super(message, {
      code: "ERR_BACKEND_UNAVAILABLE",
      ...(options && options.cause !== undefined ? { cause: options.cause } : {}),
    });
    this.name = "BackendUnavailableError";
  }
}

/** Raised when the optional browser solver cannot be loaded. */
export class BrowserSolverUnavailableError extends WaferError {
  constructor(message: string, options?: BackendUnavailableErrorOptions) {
    super(message, {
      code: "ERR_BROWSER_SOLVER_UNAVAILABLE",
      ...(options && options.cause !== undefined ? { cause: options.cause } : {}),
    });
    this.name = "BrowserSolverUnavailableError";
  }
}

/** Raised when a transport operation exceeds the configured timeout. */
export class WaferTimeoutError extends WaferError {
  constructor(message = "Transport request timed out", options?: BackendUnavailableErrorOptions) {
    super(message, {
      code: "ERR_TIMEOUT",
      ...(options && options.cause !== undefined ? { cause: options.cause } : {}),
    });
    this.name = "WaferTimeoutError";
  }
}

/** Codes carried by ChallengeSolveError. */
export type ChallengeSolveErrorCode =
  | "ERR_NO_SOLVER"
  | "ERR_SOLVER_FAILED"
  | "ERR_BROWSER_REQUIRED";

/** Options accepted when constructing a ChallengeSolveError. */
export interface ChallengeSolveErrorOptions {
  /** Failure classification code. */
  code: ChallengeSolveErrorCode;
  /** Challenge type that could not be solved. */
  challenge: ChallengeType;
  /** URL of the challenged request. */
  url: string;
  /** Solver id that ran, or null when no solver was registered. */
  solverId?: string | null;
  /** Whether clearing the challenge requires a browser solver. */
  requiresBrowser?: boolean;
  /** Response that triggered or remained after solving, when available. */
  response?: WaferResponse | null;
  /** Underlying solver error, when available. */
  cause?: unknown;
}

/** Raised when a detected challenge cannot be solved. */
export class ChallengeSolveError extends WaferError {
  /** Failure classification code. */
  declare readonly code: ChallengeSolveErrorCode;
  /** Challenge type that could not be solved. */
  readonly challenge: ChallengeType;
  /** URL of the challenged request. */
  readonly url: string;
  /** Solver id that ran, or null when no solver was registered. */
  readonly solverId: string | null;
  /** Whether clearing the challenge requires a browser solver. */
  readonly requiresBrowser: boolean;
  /** Response that triggered or remained after solving, when available. */
  readonly response: WaferResponse | null;

  constructor(message: string, options: ChallengeSolveErrorOptions) {
    super(message, {
      code: options.code,
      ...(options.cause !== undefined ? { cause: options.cause } : {}),
    });
    this.name = "ChallengeSolveError";
    this.challenge = options.challenge;
    this.url = options.url;
    this.solverId = options.solverId ?? null;
    this.requiresBrowser = options.requiresBrowser ?? false;
    this.response = options.response ?? null;
  }
}
