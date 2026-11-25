import { useEffect, useRef, useCallback } from 'react';
import { GameState, GameAction, NativeStaffingPatch } from '@/types';
import { GAME_CONSTANTS } from '@/data/initialState';
import { requestNativeStaffingPatch } from '@/systems/nativeStaffingBridge';

interface GameLoopConfig {
  speedMultiplier?: number;
  tickInterval?: number;
}

export function useGameLoop(
  state: GameState,
  dispatch: React.Dispatch<GameAction>,
  config: GameLoopConfig = {}
) {
  const { speedMultiplier = 1, tickInterval = 2000 } = config;

  const stateRef = useRef(state);
  const configRef = useRef({ speedMultiplier, tickInterval });
  const dispatchRef = useRef(dispatch);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    configRef.current = { speedMultiplier, tickInterval };
  }, [speedMultiplier, tickInterval]);

  useEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  const resetTimers = useCallback(() => {}, []);

  useEffect(() => {
    let frameId: number;
    let active = true;
    let nativePatchInFlight = false;
    let lastTickState: GameState | null = null;
    let lastTime: number | null = null;
    let accumulated = 0;

    const tick = async (snapshot: GameState, interval: number) => {
      nativePatchInFlight = true;
      lastTickState = snapshot;

      try {
        let patch: NativeStaffingPatch | null = null;
        try {
          patch = await requestNativeStaffingPatch(snapshot, GAME_CONSTANTS.TIME_INCREMENT);
        } catch {
          // Unexpected bridge failures still advance through the TypeScript simulation.
        }

        if (!active || stateRef.current !== snapshot || snapshot.isPaused || !snapshot.isBusinessHours) {
          accumulated = 0;
          lastTime = null;
          return;
        }

        if (patch) {
          dispatchRef.current({ type: 'APPLY_NATIVE_STAFFING_PATCH', patch, sourceState: snapshot });
        }
        dispatchRef.current({ type: 'TICK', deltaTime: interval });
      } finally {
        nativePatchInFlight = false;
      }
    };

    const loop = (currentTime: number) => {
      if (!active) return;

      const currentState = stateRef.current;
      const { speedMultiplier: speed, tickInterval: interval } = configRef.current;

      const deltaTime = lastTime === null ? 0 : currentTime - lastTime;
      lastTime = currentTime;

      if (!currentState.isPaused && currentState.isBusinessHours) {
        // Preserve a small backlog without bursting after a slow native call or background tab.
        accumulated = Math.min(accumulated + deltaTime * speed * currentState.gameSpeed, interval * 2);

        // Wait for the previous tick to commit before requesting the same snapshot again.
        if (accumulated >= interval && !nativePatchInFlight && currentState !== lastTickState) {
          accumulated -= interval;
          void tick(currentState, interval);
        }
      } else {
        accumulated = 0;
      }

      frameId = requestAnimationFrame(loop);
    };

    frameId = requestAnimationFrame(loop);

    return () => {
      active = false;
      cancelAnimationFrame(frameId);
    };
  }, []);

  const startLoop = useCallback(() => {
    resetTimers();
  }, [resetTimers]);

  const stopLoop = useCallback(() => {
    // loop lifetime is controlled by hook mount; pause is controlled by state
  }, []);

  return {
    startLoop,
    stopLoop,
    resetTimers,
  };
}

export default useGameLoop;
