import type { ChallengeType, Solver } from "../types";

/** Registry mapping challenge types to the last solver registered for them. */
export class SolverRegistry {
  private readonly solvers: Solver[] = [];
  private readonly byChallenge = new Map<ChallengeType, Solver>();

  constructor(solvers?: Iterable<Solver>) {
    if (solvers) {
      for (const solver of solvers) this.register(solver);
    }
  }

  /** Register a solver; later registrations win for each listed challenge. */
  register(solver: Solver): this {
    if (typeof solver.id !== "string" || solver.id.length === 0) {
      throw new TypeError("Solver id must be a non-empty string");
    }
    if (!Array.isArray(solver.challenges) || solver.challenges.length === 0) {
      throw new TypeError("Solver must list at least one challenge");
    }
    for (const challenge of solver.challenges) {
      this.byChallenge.set(challenge, solver);
    }
    if (!this.solvers.includes(solver)) this.solvers.push(solver);
    return this;
  }

  /** Return the current solver for a challenge when registered. */
  get(challenge: ChallengeType): Solver | undefined {
    return this.byChallenge.get(challenge);
  }

  /** Return unique registered solvers in registration order. */
  list(): readonly Solver[] {
    return [...this.solvers];
  }
}
