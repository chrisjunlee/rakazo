import type { VpnTestResult } from "@rakazo/contracts";
import { useEffect, useRef, useState } from "react";
import { useSave } from "../../lib/query/query";
import { playVpnSound, primeVpnAudio } from "../../lib/vpn-sounds";

/**
 * Tests one VPN: at once when `testNow` is set (a file just uploaded), and again each time
 * `turn` goes up (its turn in Test all). A press of Test plays a sound for the outcome; Test all
 * hears every outcome through `onSettled` and makes one sound at the end.
 */
export function useVpnTest(
  profileId: string,
  onTested: () => void,
  {
    testNow = false,
    turn = 0,
    onSettled,
  }: { testNow?: boolean; turn?: number; onSettled?: (connected: boolean) => void } = {},
) {
  const [result, setResult] = useState<VpnTestResult | null>(null);
  const audible = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const finish = (connected: boolean) => {
    if (audible.current) playVpnSound(connected ? "test-ok" : "test-fail");
    audible.current = false;
    settled.current?.(connected);
  };
  const test = useSave({
    save: (id: string, rpc) => rpc.computer.testVpnProfile({ id }),
    onSaved: (tested) => {
      setResult(tested);
      finish(tested.outcome === "connected");
      onTested();
    },
    onFailed: () => finish(false),
  });
  const runTest = test.run;
  useEffect(() => {
    if (testNow) runTest(profileId);
  }, [testNow, profileId, runTest]);
  useEffect(() => {
    if (turn > 0) runTest(profileId);
  }, [turn, profileId, runTest]);
  return {
    run: () => {
      primeVpnAudio();
      audible.current = true;
      runTest(profileId);
    },
    pending: test.pending,
    errored: Boolean(test.error),
    result,
  };
}
