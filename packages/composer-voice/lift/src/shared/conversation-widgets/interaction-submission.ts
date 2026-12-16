export class InteractionSubmissionGate {
  #pending = false;

  get pending(): boolean {
    return this.#pending;
  }

  async run(operation: () => Promise<void> | void): Promise<boolean> {
    if (this.#pending) return false;
    this.#pending = true;
    try {
      await operation();
      return true;
    } finally {
      this.#pending = false;
    }
  }
}
