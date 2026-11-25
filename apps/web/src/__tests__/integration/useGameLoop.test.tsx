import { StrictMode, useReducer } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GAME_CONSTANTS, initialGameState } from '@/data/initialState';
import { useGameLoop } from '@/hooks/useGameLoop';
import { gameReducer } from '@/systems/gameReducer';
import { requestNativeStaffingPatch } from '@/systems/nativeStaffingBridge';
import { GameAction, GameState, NativeStaffingPatch } from '@/types';

vi.mock('@/systems/nativeStaffingBridge', () => ({
  requestNativeStaffingPatch: vi.fn(),
}));

const requestPatch = vi.mocked(requestNativeStaffingPatch);
let frames: Map<number, FrameRequestCallback>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createState(overrides: Partial<GameState> = {}): GameState {
  return {
    ...structuredClone(initialGameState),
    isPaused: false,
    isBusinessHours: true,
    maids: [{
      id: 'test-maid',
      name: 'Test Maid',
      avatar: 'M',
      personality: 'cheerful',
      stats: { charm: 50, skill: 50, stamina: 50, speed: 50 },
      experience: 0,
      level: 1,
      role: 'server',
      status: { isWorking: false, isResting: false, currentTask: null, servingCustomerId: null },
      mood: 80,
      stamina: 100,
      fatigue: 0,
      consecutiveWorkDays: 0,
      preferredShift: 'morning',
      skillPoints: 1,
      skills: { service: 1, guestCare: 1, emergency: 1 },
      hireDate: 0,
    }],
    ...overrides,
  };
}

function createPatch(state: GameState): NativeStaffingPatch {
  return {
    maids: state.maids,
    staffing: state.staffing,
    activeIncident: null,
    incidentHistory: [],
    notifications: [],
    frame: {
      shift: 'morning',
      waitingCount: 0,
      spawnIntervalMs: 10000,
      maidProfiles: {},
      customerProfiles: {},
      serviceOutcomes: {},
      serviceProgressUpdates: {},
      serviceMetrics: {
        completedCount: 0,
        completedVipCount: 0,
        goldTotal: 0,
        tipTotal: 0,
        reputationTotal: 0,
        maxSatisfaction: 0,
      },
      customerStatusTicks: {},
      customerStatusUpdates: {},
      removedCustomerIds: [],
      serviceAssignments: [],
      spawnPlan: { spawnCount: 0, nextSpawnMs: 0 },
      spawnCandidates: [],
    },
  };
}

function renderLoop(
  initialState = createState(),
  config: Parameters<typeof useGameLoop>[2] = {},
  strict = false
) {
  const actions = vi.fn<(action: GameAction) => void>();

  function useTestLoop() {
    const [state, dispatch] = useReducer(gameReducer, initialState);
    const trackedDispatch = (action: GameAction) => {
      actions(action);
      dispatch(action);
    };
    useGameLoop(state, trackedDispatch, { tickInterval: 1000, ...config });
    return { state, dispatch: trackedDispatch };
  }

  return { ...renderHook(useTestLoop, { wrapper: strict ? StrictMode : undefined }), actions };
}

async function frameAt(time: number) {
  await act(async () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(time));
  });
}

beforeEach(() => {
  frames = new Map();
  let nextFrameId = 0;
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextFrameId;
    frames.set(id, callback);
    return id;
  }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
    frames.delete(id);
  }));
  requestPatch.mockReset();
  requestPatch.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useGameLoop native tick coordination', () => {
  it('waits for native completion, then applies its source patch before advancing the reducer', async () => {
    const pending = deferred<NativeStaffingPatch | null>();
    requestPatch.mockReturnValueOnce(pending.promise);
    const snapshot = createState();
    const patch = createPatch(snapshot);
    const { result, actions } = renderLoop(snapshot);

    await frameAt(0);
    await frameAt(1000);
    expect(requestPatch).toHaveBeenCalledExactlyOnceWith(snapshot, GAME_CONSTANTS.TIME_INCREMENT);
    expect(actions).not.toHaveBeenCalled();
    expect(result.current.state).toBe(snapshot);

    await act(async () => pending.resolve(patch));

    expect(actions.mock.calls.map(([action]) => action)).toEqual([
      { type: 'APPLY_NATIVE_STAFFING_PATCH', patch, sourceState: snapshot },
      { type: 'TICK', deltaTime: 1000 },
    ]);
    expect(result.current.state.time).toBe(snapshot.time + GAME_CONSTANTS.TIME_INCREMENT);
    expect(result.current.state.runtime.nativeStaffingPrimed).toBe(false);
  });

  it.each<{ change: string; action: GameAction | GameAction[] }>([
    { change: 'training', action: { type: 'TRAIN_MAID_SKILL', maidId: 'test-maid', skill: 'service' } },
    { change: 'skill allocation', action: { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: 'test-maid', skill: 'service' } },
    { change: 'rest', action: { type: 'TOGGLE_MAID_REST', maidId: 'test-maid' } },
    { change: 'role assignment', action: { type: 'ASSIGN_ROLE', maidId: 'test-maid', role: 'barista' } },
    { change: 'pause', action: { type: 'TOGGLE_PAUSE' } },
    { change: 'day end', action: { type: 'END_DAY' } },
    { change: 'new day', action: [{ type: 'END_DAY' }, { type: 'START_NEW_DAY' }, { type: 'TOGGLE_PAUSE' }] },
    { change: 'load', action: { type: 'LOAD_GAME', state: createState({ day: 7, time: 600 }) } },
  ])('discards the whole pending tick after $change changes its source state', async ({ action }) => {
    const pending = deferred<NativeStaffingPatch | null>();
    requestPatch.mockReturnValueOnce(pending.promise);
    const snapshot = createState();
    const { result, actions } = renderLoop(snapshot);
    await frameAt(0);
    await frameAt(1000);
    await frameAt(2000);

    act(() => {
      for (const change of Array.isArray(action) ? action : [action]) result.current.dispatch(change);
    });
    const changedState = result.current.state;
    expect(changedState).not.toBe(snapshot);
    actions.mockClear();
    await act(async () => pending.resolve(createPatch(snapshot)));

    expect(actions).not.toHaveBeenCalled();
    expect(result.current.state).toBe(changedState);
    await frameAt(60000);
    await frameAt(60999);
    expect(requestPatch).toHaveBeenCalledTimes(1);
    expect(actions).not.toHaveBeenCalled();
    await frameAt(61000);
    expect(requestPatch).toHaveBeenCalledTimes(
      changedState.isPaused || !changedState.isBusinessHours ? 1 : 2
    );
  });

  it.each(['resolve', 'reject'])('ignores native %s after unmount and cancels its frame', async (completion) => {
    const pending = deferred<NativeStaffingPatch | null>();
    requestPatch.mockReturnValueOnce(pending.promise);
    const snapshot = createState();
    const { unmount, actions } = renderLoop(snapshot);
    await frameAt(0);
    await frameAt(1000);
    const queuedFrame = [...frames.values()][0];

    unmount();
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
    await act(async () => {
      if (completion === 'resolve') pending.resolve(createPatch(snapshot));
      else pending.reject(new Error('native failed after unmount'));
      queuedFrame(2000);
    });

    expect(actions).not.toHaveBeenCalled();
    expect(requestPatch).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
  });

  it('falls back to a TypeScript tick on unexpected rejection and releases the next request', async () => {
    const pending = deferred<NativeStaffingPatch | null>();
    requestPatch.mockReturnValueOnce(pending.promise);
    const snapshot = createState();
    const { result, actions } = renderLoop(snapshot);
    await frameAt(0);
    await frameAt(1000);
    await act(async () => pending.reject(new Error('unexpected bridge rejection')));

    expect(actions).toHaveBeenCalledExactlyOnceWith({ type: 'TICK', deltaTime: 1000 });
    expect(result.current.state.time).toBe(snapshot.time + GAME_CONSTANTS.TIME_INCREMENT);
    await frameAt(2000);
    expect(requestPatch).toHaveBeenCalledTimes(2);
    expect(actions).toHaveBeenCalledTimes(2);
    expect(result.current.state.time).toBe(snapshot.time + GAME_CONSTANTS.TIME_INCREMENT * 2);
  });

  it('keeps one animation frame loop under StrictMode effect replay', async () => {
    const { unmount, actions } = renderLoop(createState(), {}, true);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);

    await frameAt(0);
    await frameAt(1000);
    expect(requestPatch).toHaveBeenCalledTimes(1);
    expect(actions).toHaveBeenCalledExactlyOnceWith({ type: 'TICK', deltaTime: 1000 });
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
  });

  it.each([
    { gameSpeed: 1 as const, speedMultiplier: 1, ticks: 1 },
    { gameSpeed: 4 as const, speedMultiplier: 1, ticks: 4 },
    { gameSpeed: 2 as const, speedMultiplier: 2, ticks: 4 },
  ])('advances $ticks browser ticks per second at $gameSpeed × $speedMultiplier speed', async (config) => {
    const snapshot = createState({ gameSpeed: config.gameSpeed });
    const { result, actions } = renderLoop(snapshot, { speedMultiplier: config.speedMultiplier });
    for (const time of [0, 250, 500, 750, 1000]) await frameAt(time);

    expect(requestPatch).toHaveBeenCalledTimes(config.ticks);
    expect(actions).toHaveBeenCalledTimes(config.ticks);
    expect(actions.mock.calls.every(([action]) => action.type === 'TICK' && action.deltaTime === 1000)).toBe(true);
    expect(result.current.state.time).toBe(snapshot.time + GAME_CONSTANTS.TIME_INCREMENT * config.ticks);
    expect(new Set(requestPatch.mock.calls.map(([state]) => state)).size).toBe(config.ticks);
  });

  it.each([
    { isPaused: true },
    { isBusinessHours: false },
  ])('does not request or tick while inactive: %j', async (state) => {
    const { actions } = renderLoop(createState(state));
    await frameAt(0);
    await frameAt(60000);
    expect(requestPatch).not.toHaveBeenCalled();
    expect(actions).not.toHaveBeenCalled();
  });

  it('resumes without accumulating paused time', async () => {
    const { result, actions } = renderLoop(createState({ isPaused: true }));
    await frameAt(0);
    await frameAt(60000);
    act(() => result.current.dispatch({ type: 'TOGGLE_PAUSE' }));
    actions.mockClear();
    await frameAt(60999);
    expect(actions).not.toHaveBeenCalled();
    await frameAt(61000);
    expect(actions).toHaveBeenCalledExactlyOnceWith({ type: 'TICK', deltaTime: 1000 });
  });

  it('serializes native work and caps the backlog after a long frame gap', async () => {
    const pending = deferred<NativeStaffingPatch | null>();
    requestPatch.mockReturnValueOnce(pending.promise);
    const snapshot = createState();
    const { actions } = renderLoop(snapshot);
    await frameAt(0);
    await frameAt(1000);
    await frameAt(60000);
    await frameAt(60016);
    expect(requestPatch).toHaveBeenCalledTimes(1);
    expect(actions).not.toHaveBeenCalled();

    await act(async () => pending.resolve(createPatch(snapshot)));
    await frameAt(60032);
    expect(requestPatch).toHaveBeenCalledTimes(2);
    await frameAt(60048);
    expect(requestPatch).toHaveBeenCalledTimes(3);
    await frameAt(60064);
    expect(requestPatch).toHaveBeenCalledTimes(3);
    expect(actions.mock.calls.filter(([action]) => action.type === 'TICK')).toHaveLength(3);
  });

  it('waits for the dispatched state to commit before requesting the same snapshot again', async () => {
    const dispatch = vi.fn();
    const snapshot = createState();
    const { rerender } = renderHook(({ state }) => useGameLoop(state, dispatch, { tickInterval: 1000 }), {
      initialProps: { state: snapshot },
    });
    await frameAt(0);
    await frameAt(1000);
    await frameAt(2000);
    expect(requestPatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'TICK', deltaTime: 1000 });

    rerender({ state: gameReducer(snapshot, { type: 'TICK', deltaTime: 1000 }) });
    await frameAt(2016);
    expect(requestPatch).toHaveBeenCalledTimes(2);
  });
});
