export type MicRouteConsumer<Frame> = (frame: Frame) => void;

export type MicTargetLease = Readonly<{
  id: number;
  owner: string;
}>;

export function createMicRouteAuthority<Frame>() {
  let nextLeaseId = 0;
  let target: {
    lease: MicTargetLease;
    consumer: MicRouteConsumer<Frame>;
  } | null = null;

  return {
    claimTarget(owner: string, consumer: MicRouteConsumer<Frame>): MicTargetLease {
      const lease = Object.freeze({ id: ++nextLeaseId, owner });
      target = { lease, consumer };
      return lease;
    },

    releaseTarget(lease: MicTargetLease): boolean {
      if (target?.lease !== lease) return false;
      target = null;
      return true;
    },

    route(frame: Frame): void {
      target?.consumer(frame);
    },
  };
}
