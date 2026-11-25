import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GAME_CONSTANTS, initialGameState } from '@/data/initialState';
import { applyServiceComboToRewards } from '@/systems/comboSystem';
import { calculateRewards } from '@/systems/customerSystem';
import { calculateDailyOperatingCost } from '@/systems/financeSystem';
import { gameReducer } from '@/systems/gameReducer';
import { createServiceReport, normalizeServiceReport } from '@/systems/serviceReportSystem';
import { Customer, GameAction, GameState, Maid, NativeStaffingFrame, NativeStaffingPatch } from '@/types';

function createMaid(overrides: Partial<Maid> = {}): Maid {
  return {
    id: 'maid-service',
    name: '小澪',
    avatar: '🌿',
    personality: 'elegant',
    stats: { charm: 90, skill: 90, stamina: 80, speed: 50 },
    experience: 80,
    level: 1,
    role: 'server',
    status: { isWorking: true, isResting: false, currentTask: 'serving', servingCustomerId: 'customer-service' },
    mood: 100,
    stamina: 100,
    fatigue: 0,
    consecutiveWorkDays: 0,
    preferredShift: 'morning',
    skillPoints: 0,
    skills: { service: 1, guestCare: 2, emergency: 0 },
    hireDate: 1,
    lastTrainingDay: 0,
    ...overrides,
  };
}

function createCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'customer-service',
    name: '小林',
    type: 'regular',
    avatar: '🙂',
    order: { items: [], totalPrice: 100, preparedItems: [] },
    patience: 100,
    satisfaction: 50,
    status: 'waiting_order',
    arrivalTime: Date.now(),
    seatId: 'seat-1',
    serviceProgress: 100,
    serviceStartTime: Date.now(),
    servingMaidId: 'maid-service',
    ...overrides,
  };
}

function createState(): GameState {
  const state = structuredClone(initialGameState);
  return {
    ...state,
    isPaused: false,
    maids: [createMaid()],
    customers: [createCustomer()],
    achievements: [],
    tasks: [],
    staffing: { ...state.staffing, autoRest: { ...state.staffing.autoRest, enabled: false } },
  };
}

function createFrame(state: GameState): NativeStaffingFrame {
  return {
    shift: 'morning',
    waitingCount: state.customers.length,
    spawnIntervalMs: 60_000,
    maidProfiles: {},
    customerProfiles: Object.fromEntries(state.customers.map((customer) => [customer.id, {
      nextPatience: 96,
      shouldLeave: false,
      reputationPenalty: 0,
    }])),
    serviceOutcomes: Object.fromEntries(state.customers.map((customer) => [customer.id, {
      satisfaction: 0,
      gold: 99999,
      tip: 99999,
      reputation: 99,
      maidExperience: 99999,
      comboMultiplier: 99,
    }])),
    serviceProgressUpdates: Object.fromEntries(state.customers.map((customer) => [customer.id, {
      nextProgress: 100,
      completed: true,
    }])),
    serviceMetrics: {
      completedCount: 99,
      completedVipCount: 99,
      goldTotal: 99999,
      tipTotal: 99999,
      reputationTotal: 99,
      maxSatisfaction: 0,
    },
    customerStatusTicks: {},
    customerStatusUpdates: {},
    removedCustomerIds: [],
    serviceAssignments: [],
    spawnPlan: { spawnCount: 0, nextSpawnMs: 0 },
    spawnCandidates: [],
  };
}

function createPatch(state: GameState, frame = createFrame(state)): NativeStaffingPatch {
  return {
    maids: state.maids.map((maid) => ({ ...maid, stamina: 97.5, mood: 99, fatigue: 2.1 })),
    staffing: state.staffing,
    activeIncident: null,
    incidentHistory: [],
    notifications: [],
    frame,
  };
}

function completeManually(state: GameState): GameState {
  return gameReducer(state, { type: 'COMPLETE_SERVICE', maidId: state.maids[0].id, customerId: state.customers[0].id });
}

describe('Service settlement integration', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses final satisfaction for rewards and experience and records a perfect service only once', () => {
    const state = createState();
    const expectedRewards = calculateRewards({ ...state.customers[0], satisfaction: 99 }, state.maids[0]);
    const next = completeManually(state);

    expect(next.customers[0]).toMatchObject({ status: 'eating', satisfaction: 99, serviceProgress: 100 });
    expect(next.customers[0].servingMaidId).toBeUndefined();
    expect(next.maids[0]).toMatchObject({ level: 2, experience: 5, skillPoints: 1 });
    expect(next.maids[0].status).toMatchObject({ isWorking: false, servingCustomerId: null, currentTask: null });
    expect(next.finance.gold).toBe(state.finance.gold + expectedRewards.gold + expectedRewards.tip);
    expect(next.finance.dailyRevenue).toBe(expectedRewards.gold + expectedRewards.tip);
    expect(next.statistics).toMatchObject({ totalCustomersServed: 1, totalTipsEarned: expectedRewards.tip, perfectServicesCount: 1 });
    expect(next.serviceReport).toEqual({
      day: 1,
      servedCount: 1,
      lostCount: 0,
      satisfactionTotal: 99,
      tipsEarned: expectedRewards.tip,
      experienceEarned: 25,
      byMaid: {
        'maid-service': {
          name: '小澪',
          servedCount: 1,
          satisfactionTotal: 99,
          tipsEarned: expectedRewards.tip,
          experienceEarned: 25,
        },
      },
    });
    expect(next.notifications.filter((notification) => notification.id.startsWith('maid_level_up_'))).toHaveLength(1);
    expect(next.notifications).toHaveLength(1);
    expect(completeManually(next)).toBe(next);
    expect(state.maids[0].experience).toBe(80);
    expect(state.serviceReport.servedCount).toBe(0);
  });

  it('settles manual, fallback ticks and native frames with identical rewards, experience and reports', () => {
    const state = createState();
    state.runtime.customerStreak = 3;
    const frame = createFrame(state);
    const manual = completeManually({
      ...state,
      runtime: { ...state.runtime, nativeStaffingFrame: frame },
    });
    const fallback = gameReducer(state, { type: 'TICK', deltaTime: 0 });
    const primed = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch: createPatch(state, frame), sourceState: state });
    const native = gameReducer(primed, { type: 'TICK', deltaTime: 0 });

    for (const next of [fallback, native]) {
      expect(next.finance).toEqual(manual.finance);
      expect(next.statistics).toEqual(manual.statistics);
      expect(next.reputation).toBe(manual.reputation);
      expect(next.serviceReport).toEqual(manual.serviceReport);
      expect(next.maids[0]).toMatchObject({ level: 2, experience: 5, skillPoints: 1 });
      expect(next.runtime.customerStreak).toBe(4);
      expect(next.runtime.customersServedToday).toBe(1);
      expect(next.notifications.filter((notification) => notification.id.startsWith('maid_level_up_'))).toHaveLength(1);
    }

    const repeated = gameReducer(native, {
      type: 'APPLY_NATIVE_STAFFING_PATCH',
      patch: createPatch(state, frame),
    });
    const tickedAgain = gameReducer(repeated, { type: 'TICK', deltaTime: 0 });
    expect(tickedAgain.finance).toEqual(native.finance);
    expect(tickedAgain.statistics).toEqual(native.statistics);
    expect(tickedAgain.serviceReport).toEqual(native.serviceReport);
    expect(tickedAgain.maids[0].experience).toBe(native.maids[0].experience);
  });

  it('applies combo progression per actual service and attributes reports to each maid', () => {
    const state = createState();
    const secondMaid = createMaid({ id: 'maid-second', name: '小夏', status: { ...state.maids[0].status, servingCustomerId: 'customer-second' } });
    const secondCustomer = createCustomer({ id: 'customer-second', servingMaidId: secondMaid.id, seatId: 'seat-2', type: 'vip' });
    state.maids.push(secondMaid);
    state.customers.push(secondCustomer);
    state.runtime.customerStreak = 2;
    const firstRewards = calculateRewards({ ...state.customers[0], satisfaction: 99 }, state.maids[0]);
    const secondRewards = applyServiceComboToRewards(calculateRewards({ ...secondCustomer, satisfaction: 100 }, secondMaid), 3);
    const primed = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch: createPatch(state), sourceState: state });
    const next = gameReducer(primed, { type: 'TICK', deltaTime: 0 });

    expect(next.statistics.totalCustomersServed).toBe(2);
    expect(next.finance.dailyRevenue).toBe(firstRewards.gold + firstRewards.tip + secondRewards.gold + secondRewards.tip);
    expect(next.serviceReport.servedCount).toBe(2);
    expect(next.serviceReport.satisfactionTotal).toBe(199);
    expect(next.serviceReport.byMaid['maid-service'].servedCount).toBe(1);
    expect(next.serviceReport.byMaid['maid-second'].servedCount).toBe(1);
    expect(next.runtime.customerStreak).toBe(4);
  });

  it('requires actual completed progress even when a native completion flag or metrics claim success', () => {
    const state = createState();
    state.customers[0].serviceProgress = 20;
    const frame = createFrame(state);
    frame.serviceProgressUpdates[state.customers[0].id] = { nextProgress: 30, completed: true };
    const primed = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch: createPatch(state, frame), sourceState: state });
    const next = gameReducer(primed, { type: 'TICK', deltaTime: 0 });
    expect(next.customers[0].serviceProgress).toBe(30);
    expect(next.customers[0].status).toBe('waiting_order');
    expect(next.finance).toEqual(state.finance);
    expect(next.serviceReport.servedCount).toBe(0);
    expect(next.maids[0].experience).toBe(80);
  });

  it.each([
    { name: 'ordinary', time: 540, waitingCount: 1, emergencyBonus: 0.01, shiftBonus: 0.08 },
    { name: 'peak', time: 720, waitingCount: 1, emergencyBonus: 0.09, shiftBonus: -0.04 },
    { name: 'crowded', time: 540, waitingCount: 3, emergencyBonus: 0.09, shiftBonus: 0.08 },
  ])('matches native progress profiles with fallback specialty formulas for $name service', ({ time, waitingCount, emergencyBonus, shiftBonus }) => {
    const state = createState();
    state.time = time;
    state.maids[0].stats.speed = 10;
    state.maids[0].skills = { service: 1, guestCare: 0, emergency: 1 };
    state.customers[0].serviceProgress = 0;
    for (let index = 1; index < waitingCount; index += 1) {
      state.customers.push(createCustomer({ id: `waiting-${index}`, status: 'seated', servingMaidId: undefined, seatId: `seat-${index + 1}` }));
    }
    state.customers.push(
      createCustomer({ id: 'eating-1', status: 'eating', servingMaidId: undefined, seatId: 'seat-4' }),
      createCustomer({ id: 'eating-2', status: 'eating', servingMaidId: undefined, seatId: 'seat-5' })
    );
    const profileMultiplier = 1 + waitingCount * 0.02 + shiftBonus + 0.06 + emergencyBonus - 2.1 * 0.0035;
    const frame = createFrame(state);
    frame.waitingCount = waitingCount;
    frame.serviceProgressUpdates = {};
    frame.maidProfiles[state.maids[0].id] = {
      baseServiceProgressDelta: 25,
      serviceProgressMultiplier: profileMultiplier,
      satisfactionBonus: 0,
      serviceScore: 1,
      roleAllowed: true,
    };
    const fallback = gameReducer(state, { type: 'TICK', deltaTime: 0 });
    const primed = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch: createPatch(state, frame), sourceState: state });
    const native = gameReducer(primed, { type: 'TICK', deltaTime: 0 });
    expect(fallback.customers[0].serviceProgress).toBeCloseTo(25 * profileMultiplier);
    expect(native.customers[0].serviceProgress).toBeCloseTo(fallback.customers[0].serviceProgress ?? 0);
  });

  it.each([0.5, 1, 2, 4] as const)('does not impose real-clock penalties after pause and reload at game speed %s', (gameSpeed) => {
    const state = createState();
    state.isPaused = true;
    state.gameSpeed = gameSpeed;
    state.customers[0].serviceStartTime = Date.now() - 24 * 60 * 60 * 1000;
    expect(gameReducer(state, { type: 'TICK', deltaTime: 60000 })).toBe(state);
    const loaded = gameReducer(initialGameState, { type: 'LOAD_GAME', state });
    const resumed = gameReducer(loaded, { type: 'TOGGLE_PAUSE' });
    const manual = completeManually(resumed);
    const ticked = gameReducer(resumed, { type: 'TICK', deltaTime: 0 });
    expect(manual.customers[0].satisfaction).toBe(99);
    expect(ticked.customers[0].satisfaction).toBe(99);
    expect(ticked.serviceReport).toEqual(manual.serviceReport);
    expect(ticked.finance).toEqual(manual.finance);
  });

  const completionGuards: { name: string; change: (state: GameState) => void }[] = [
    { name: 'paused', change: (state) => { state.isPaused = true; } },
    { name: 'closed', change: (state) => { state.isBusinessHours = false; } },
    { name: 'already eating', change: (state) => { state.customers[0].status = 'eating'; } },
    { name: 'incomplete progress', change: (state) => { state.customers[0].serviceProgress = 99; } },
    { name: 'missing progress', change: (state) => { state.customers[0].serviceProgress = undefined; } },
    { name: 'invalid progress', change: (state) => { state.customers[0].serviceProgress = Number.NaN; } },
    { name: 'resting maid', change: (state) => { state.maids[0].status.isResting = true; } },
    { name: 'idle maid', change: (state) => { state.maids[0].status.isWorking = false; } },
    { name: 'wrong customer binding', change: (state) => { state.maids[0].status.servingCustomerId = 'other'; } },
    { name: 'wrong maid binding', change: (state) => { state.customers[0].servingMaidId = 'other'; } },
  ];

  it.each(completionGuards)('rejects manual completion for $name', ({ change }) => {
    const state = createState();
    change(state);
    expect(completeManually(state)).toBe(state);
  });

  it.each(['START_SERVICE', 'SERVE_CUSTOMER', 'MANUAL_ASSIGN_SERVICE'] as const)('uses legal dispatch checks for %s and never resets an active service', (type) => {
    const state = createState();
    const action: GameAction = { type, maidId: state.maids[0].id, customerId: state.customers[0].id };
    expect(gameReducer(state, action)).toBe(state);
    const seated = createState();
    seated.maids[0].status = { isWorking: false, isResting: false, currentTask: null, servingCustomerId: null };
    seated.customers[0] = createCustomer({ status: 'seated', servingMaidId: undefined, serviceProgress: undefined });
    const assigned = gameReducer(seated, action);
    expect(assigned.customers[0]).toMatchObject({ status: 'waiting_order', servingMaidId: state.maids[0].id, serviceProgress: 0 });
    expect(assigned.maids[0].status.servingCustomerId).toBe(state.customers[0].id);
    expect(gameReducer(assigned, action)).toBe(assigned);
    expect(gameReducer({ ...seated, isPaused: true }, action).customers[0].status).toBe('seated');
  });

  it.each(['TOGGLE_MAID_REST', 'FIRE_MAID'] as const)('releases waiting customers on %s', (type) => {
    const state = createState();
    const next = gameReducer(state, { type, maidId: state.maids[0].id });
    expect(next.customers[0]).toMatchObject({ status: 'seated' });
    expect(next.customers[0].servingMaidId).toBeUndefined();
    expect(next.customers[0].serviceProgress).toBeUndefined();
    const ticked = gameReducer(next, { type: 'TICK', deltaTime: 0 });
    expect(ticked.serviceReport.servedCount).toBe(0);
    expect(ticked.statistics.totalCustomersServed).toBe(0);
    expect(ticked.finance).toEqual(state.finance);
  });

  it('does not advance orphaned services or services interrupted by exhaustion', () => {
    const state = createState();
    state.maids[0].stamina = 1;
    const next = gameReducer(state, { type: 'TICK', deltaTime: 0 });
    expect(next.maids[0].status.isResting).toBe(true);
    expect(next.customers[0].status).toBe('seated');
    expect(next.customers[0].serviceProgress).toBeUndefined();
    expect(next.serviceReport.servedCount).toBe(0);

    const orphaned = createState();
    orphaned.customers[0].servingMaidId = 'missing-maid';
    orphaned.maids = [];
    const repaired = gameReducer(orphaned, { type: 'TICK', deltaTime: 0 });
    expect(repaired.customers[0].status).toBe('seated');
    expect(repaired.serviceReport.servedCount).toBe(0);
  });

  it.each([false, true])('records timeout once and releases the maid with native=%s', (native) => {
    const state = createState();
    state.customers[0].patience = 0;
    let input = state;
    if (native) {
      const frame = createFrame(state);
      frame.customerProfiles[state.customers[0].id] = { nextPatience: 0, shouldLeave: true, reputationPenalty: 2 };
      input = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch: createPatch(state, frame), sourceState: state });
    }
    const next = gameReducer(input, { type: 'TICK', deltaTime: 0 });
    expect(next.customers[0].status).toBe('leaving');
    expect(next.customers[0].servingMaidId).toBeUndefined();
    expect(next.maids[0].status).toMatchObject({ isWorking: false, servingCustomerId: null });
    expect(next.serviceReport).toMatchObject({ servedCount: 0, lostCount: 1, experienceEarned: 0 });
    expect(next.finance).toEqual(state.finance);
    const second = gameReducer(next, { type: 'TICK', deltaTime: 0 });
    expect(second.serviceReport.lostCount).toBe(1);
    expect(second.serviceReport.servedCount).toBe(0);
    expect(second.maids[0].experience).toBe(80);
  });

  it('preserves permanent development fields from the current state when applying an older native maid shape', () => {
    const state = createState();
    Object.assign(state.maids[0], { level: 4, experience: 88, skillPoints: 3, lastTrainingDay: 1 });
    state.maids[0].stats.charm = 98;
    state.maids[0].skills.guestCare = 4;
    const patch = createPatch(state);
    patch.maids[0] = createMaid({ experience: 1, level: 1, skillPoints: 0 });
    delete patch.maids[0].lastTrainingDay;
    const next = gameReducer(state, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch, sourceState: state });
    expect(next.maids[0]).toMatchObject({ level: 4, experience: 88, skillPoints: 3, lastTrainingDay: 1 });
    expect(next.maids[0].stats).toEqual(state.maids[0].stats);
    expect(next.maids[0].skills).toEqual(state.maids[0].skills);

    const changedState = gameReducer(state, { type: 'TOGGLE_PAUSE' });
    expect(gameReducer(changedState, { type: 'APPLY_NATIVE_STAFFING_PATCH', patch, sourceState: state })).toBe(changedState);
  });

  it('repairs invalid loaded bindings, keeps valid service progress and defaults legacy report fields', () => {
    const state = createState();
    state.customers[0].serviceProgress = 65;
    const valid = gameReducer(initialGameState, { type: 'LOAD_GAME', state });
    expect(valid.customers[0].serviceProgress).toBe(65);
    expect(valid.maids[0].status.servingCustomerId).toBe(state.customers[0].id);
    const legacy = structuredClone(state) as GameState;
    delete (legacy as Partial<GameState>).serviceReport;
    delete legacy.maids[0].lastTrainingDay;
    legacy.maids[0].status.isResting = true;
    const repaired = gameReducer(initialGameState, { type: 'LOAD_GAME', state: legacy });
    expect(repaired.serviceReport).toEqual(createServiceReport(1));
    expect(repaired.maids[0].lastTrainingDay).toBe(0);
    expect(repaired.maids[0].status.servingCustomerId).toBeNull();
    expect(repaired.customers[0].status).toBe('seated');
    expect(repaired.customers[0].servingMaidId).toBeUndefined();
  });

  it('normalizes missing and malformed reports, sanitizes nested counters and rejects a previous day report', () => {
    expect(normalizeServiceReport(undefined, 3)).toEqual(createServiceReport(3));
    expect(normalizeServiceReport({
      servedCount: -1,
      lostCount: 2.9,
      tipsEarned: Number.NaN,
      byMaid: { valid: { name: '小澪', servedCount: 1, experienceEarned: 25 }, invalid: null },
    }, 3)).toMatchObject({
      day: 3,
      servedCount: 0,
      lostCount: 2,
      tipsEarned: 0,
      byMaid: { valid: { name: '小澪', servedCount: 1, experienceEarned: 25, tipsEarned: 0, satisfactionTotal: 0 } },
    });
    expect(normalizeServiceReport({ ...createServiceReport(2), servedCount: 10 }, 3)).toEqual(createServiceReport(3));
  });

  it('caps aggregate and per-maid satisfaction and safely rejects arrays and malformed fields', () => {
    for (const value of [null, false, 42, 'invalid', [], [createServiceReport(1)]]) {
      expect(normalizeServiceReport(value, 1)).toEqual(createServiceReport(1));
    }
    const normalized = normalizeServiceReport({
      servedCount: 2,
      satisfactionTotal: 999,
      lostCount: Number.POSITIVE_INFINITY,
      experienceEarned: '999',
      byMaid: {
        valid: { name: '小澪', servedCount: 1, satisfactionTotal: 999, tipsEarned: -1, experienceEarned: Number.NaN },
        empty: { name: null, servedCount: -1, satisfactionTotal: 999 },
        invalid: ['not a report'],
      },
    }, 1);
    expect(normalized.satisfactionTotal).toBe(200);
    expect(normalized.lostCount).toBe(0);
    expect(normalized.experienceEarned).toBe(0);
    expect(normalized.byMaid.valid.satisfactionTotal).toBe(100);
    expect(normalized.byMaid.empty.satisfactionTotal).toBe(0);
    expect(normalized.byMaid.invalid).toBeUndefined();
    expect(normalizeServiceReport({ byMaid: [] }, 1).byMaid).toEqual({});
  });
});

describe('Daily settlement guards', () => {
  it('charges operating costs once and prevents repeated day skipping', () => {
    const state = createState();
    state.finance.dailyRevenue = 500;
    state.finance.dailyExpenses = 200;
    const cost = calculateDailyOperatingCost(state.maids, state.facility);
    const closed = gameReducer(state, { type: 'END_DAY' });
    expect(closed.finance.gold).toBe(state.finance.gold - cost);
    expect(closed.finance.history).toEqual([{ day: 1, revenue: 500, expenses: 200 + cost, profit: 500 - 200 - cost }]);
    expect(gameReducer(closed, { type: 'END_DAY' })).toBe(closed);
    expect(gameReducer({ ...closed, isBusinessHours: true }, { type: 'END_DAY' }).finance).toEqual(closed.finance);
    expect(gameReducer(state, { type: 'START_NEW_DAY' })).toBe(state);
    const next = gameReducer(closed, { type: 'START_NEW_DAY' });
    expect(next).toMatchObject({ day: 2, time: GAME_CONSTANTS.BUSINESS_START_TIME, isPaused: true, isBusinessHours: true });
    expect(next.serviceReport).toEqual(createServiceReport(2));
    expect(next.finance.dailyRevenue).toBe(0);
    expect(next.finance.dailyExpenses).toBe(0);
    expect(gameReducer(next, { type: 'START_NEW_DAY' })).toBe(next);
  });

  it('shares automatic closing settlement with END_DAY and allows the legacy closing-time day transition', () => {
    const state = createState();
    state.customers = [];
    state.maids = [];
    state.time = GAME_CONSTANTS.BUSINESS_END_TIME - GAME_CONSTANTS.TIME_INCREMENT;
    const automatic = gameReducer(state, { type: 'TICK', deltaTime: 0 });
    const manual = gameReducer(state, { type: 'END_DAY' });
    expect(automatic.finance).toEqual(manual.finance);
    expect(automatic.isBusinessHours).toBe(false);
    expect(automatic.isPaused).toBe(true);
    expect(automatic.dailySummaryOpen).toBe(true);
    expect(gameReducer(automatic, { type: 'END_DAY' })).toBe(automatic);
    const legacy = { ...state, time: GAME_CONSTANTS.BUSINESS_END_TIME };
    const next = gameReducer(legacy, { type: 'START_NEW_DAY' });
    expect(next.day).toBe(2);
    expect(gameReducer(next, { type: 'START_NEW_DAY' })).toBe(next);
  });
});
