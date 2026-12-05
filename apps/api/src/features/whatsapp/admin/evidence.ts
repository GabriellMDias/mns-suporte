export type WorkerObservation = {
  id: string;
  checkedAt: string;
  state: "operational" | "degraded";
};

export function createOperationalEvidence() {
  const latest = new Map<string, WorkerObservation>();
  return {
    record(id: string, ok: boolean) {
      latest.set(id, {
        id,
        checkedAt: new Date().toISOString(),
        state: ok ? "operational" : "degraded",
      });
    },
    read(id: string) {
      return latest.get(id);
    },
  };
}
export type OperationalEvidence = ReturnType<typeof createOperationalEvidence>;
