import { describe, expect, it } from 'vitest';
import { initialGameState } from '@/data/initialState';
import { gameReducer } from '@/systems/gameReducer';
import {
  getTrainingBlockedReason,
  getTrainingCost,
  MAID_SKILL_KEYS,
  TRAINING_EXPERIENCE,
  TRAINING_FATIGUE_COST,
  TRAINING_STAMINA_COST,
} from '@/systems/maidDevelopmentSystem';
import { normalizeMaidState } from '@/systems/maidSystem';
import { getMaidSatisfactionBonus, getServiceProgressMultiplier } from '@/systems/staffingSystem';
import { Customer, GameState, Maid, MaidSkillKey } from '@/types';

function createMaid(overrides: Partial<Maid> = {}): Maid {
  return {
    id: 'maid-development',
    name: '小葵',
    avatar: '🌸',
    personality: 'cheerful',
    stats: { charm: 80, skill: 80, stamina: 80, speed: 50 },
    experience: 0,
    level: 1,
    role: 'server',
    status: { isWorking: false, isResting: false, currentTask: null, servingCustomerId: null },
    mood: 100,
    stamina: 100,
    fatigue: 0,
    consecutiveWorkDays: 0,
    preferredShift: 'morning',
    skillPoints: 0,
    skills: { service: 0, guestCare: 0, emergency: 0 },
    hireDate: 1,
    ...overrides,
  };
}

function createState(maid = createMaid()): GameState {
  return {
    ...structuredClone(initialGameState),
    maids: [maid],
    achievements: [],
    tasks: [],
    isPaused: false,
  };
}

function createCustomer(): Customer {
  return {
    id: 'customer-development',
    name: '常客',
    type: 'regular',
    avatar: '🙂',
    order: { items: [], totalPrice: 80, preparedItems: [] },
    patience: 100,
    satisfaction: 50,
    status: 'seated',
    arrivalTime: 1,
    seatId: 'seat-1',
  };
}

describe('Maid development integration', () => {
  it('earns experience through service, levels up, allocates a specialty and trains while paused', () => {
    let state = createState(createMaid({ experience: 80 }));
    state.customers = [createCustomer()];
    state = gameReducer(state, {
      type: 'START_SERVICE',
      maidId: state.maids[0].id,
      customerId: state.customers[0].id,
    });
    state = gameReducer(state, {
      type: 'UPDATE_CUSTOMER',
      customerId: state.customers[0].id,
      updates: { serviceProgress: 100 },
    });
    state = gameReducer(state, {
      type: 'COMPLETE_SERVICE',
      maidId: state.maids[0].id,
      customerId: state.customers[0].id,
    });

    expect(state.maids[0]).toMatchObject({ level: 2, experience: 3, skillPoints: 1 });
    expect(state.maids[0].stats).toEqual({ charm: 82, skill: 82, stamina: 82, speed: 52 });
    expect(state.serviceReport).toMatchObject({ servedCount: 1, experienceEarned: 23 });
    expect(state.notifications.filter((notification) => notification.id.startsWith('maid_level_up_'))).toHaveLength(1);

    const speedBefore = getServiceProgressMultiplier(state.maids[0], 'morning', 1, state.staffing);
    state = gameReducer(state, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: state.maids[0].id, skill: 'service' });
    expect(state.maids[0].skills.service).toBe(1);
    expect(state.maids[0].skillPoints).toBe(0);
    expect(getServiceProgressMultiplier(state.maids[0], 'morning', 1, state.staffing)).toBeGreaterThan(speedBefore);

    state = gameReducer(state, { type: 'TOGGLE_PAUSE' });
    const satisfactionBefore = getMaidSatisfactionBonus(state.maids[0], state.staffing);
    const goldBefore = state.finance.gold;
    state = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'guestCare' });
    expect(state.maids[0]).toMatchObject({ experience: 43, lastTrainingDay: 1 });
    expect(state.maids[0].skills.guestCare).toBe(1);
    expect(getMaidSatisfactionBonus(state.maids[0], state.staffing)).toBe(satisfactionBefore + 2);
    expect(state.finance.gold).toBe(goldBefore - 120);
    expect(state.finance.dailyExpenses).toBe(120);
    expect(gameReducer(state, { type: 'TICK', deltaTime: 1000 })).toBe(state);
  });

  it.each(MAID_SKILL_KEYS)('applies the existing %s staffing benefit immediately', (skill) => {
    const state = createState(createMaid({ skillPoints: 1 }));
    const beforeSpeed = getServiceProgressMultiplier(state.maids[0], 'peak', 3, state.staffing);
    const beforeSatisfaction = getMaidSatisfactionBonus(state.maids[0], state.staffing);
    const next = gameReducer(state, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: state.maids[0].id, skill });

    expect(next.maids[0].skills[skill]).toBe(1);
    expect(next.maids[0].skillPoints).toBe(0);
    expect(next.notifications.at(-1)?.type).toBe('success');
    if (skill === 'guestCare') {
      expect(getMaidSatisfactionBonus(next.maids[0], next.staffing)).toBe(beforeSatisfaction + 2);
    } else {
      expect(getServiceProgressMultiplier(next.maids[0], 'peak', 3, next.staffing)).toBeGreaterThan(beforeSpeed);
    }
  });

  it.each([
    { name: 'ordinary service with two eating customers', time: 540, waitingCount: 1, emergencyBonus: 0.01 },
    { name: 'peak service', time: 720, waitingCount: 1, emergencyBonus: 0.09 },
    { name: 'three waiting customers', time: 540, waitingCount: 3, emergencyBonus: 0.09 },
  ])('gives each specialty its intended actual service benefit during $name', ({ time, waitingCount, emergencyBonus }) => {
    const maid = createMaid({
      stats: { charm: 50, skill: 50, stamina: 80, speed: 10 },
      skillPoints: 1,
      status: { isWorking: true, isResting: false, currentTask: 'serving', servingCustomerId: 'customer-development' },
    });
    const state = createState(maid);
    state.time = time;
    state.customers = [{
      ...createCustomer(),
      status: 'waiting_order',
      serviceProgress: 0,
      servingMaidId: maid.id,
    }];
    for (let index = 1; index < waitingCount; index += 1) {
      state.customers.push({ ...createCustomer(), id: `waiting-${index}`, seatId: `seat-${index + 1}` });
    }
    state.customers.push(
      { ...createCustomer(), id: 'eating-1', status: 'eating', seatId: 'seat-4' },
      { ...createCustomer(), id: 'eating-2', status: 'eating', seatId: 'seat-5' }
    );

    const baseline = gameReducer(state, { type: 'TICK', deltaTime: 0 });
    const baselineProgress = baseline.customers[0].serviceProgress ?? 0;
    const results = Object.fromEntries(MAID_SKILL_KEYS.map((skill) => {
      const allocated = gameReducer(state, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: maid.id, skill });
      return [skill, gameReducer(allocated, { type: 'TICK', deltaTime: 0 })];
    })) as Record<MaidSkillKey, GameState>;

    expect((results.service.customers[0].serviceProgress ?? 0) - baselineProgress).toBeCloseTo(25 * 0.06);
    expect((results.emergency.customers[0].serviceProgress ?? 0) - baselineProgress).toBeCloseTo(25 * emergencyBonus);
    expect(results.guestCare.customers[0].serviceProgress).toBeCloseTo(baselineProgress);
    if (emergencyBonus === 0.09) {
      expect(results.emergency.customers[0].serviceProgress).toBeGreaterThan(results.service.customers[0].serviceProgress ?? 0);
    } else {
      expect(results.service.customers[0].serviceProgress).toBeGreaterThan(results.emergency.customers[0].serviceProgress ?? 0);
    }

    const satisfactionBySkill = MAID_SKILL_KEYS.map((skill) => {
      const ready = gameReducer(results[skill], {
        type: 'UPDATE_CUSTOMER',
        customerId: state.customers[0].id,
        updates: { serviceProgress: 100 },
      });
      const settled = gameReducer(ready, { type: 'COMPLETE_SERVICE', maidId: maid.id, customerId: state.customers[0].id });
      return settled.customers[0].satisfaction;
    });
    expect(satisfactionBySkill[1]).toBe(satisfactionBySkill[0] + 2);
    expect(satisfactionBySkill[2]).toBe(satisfactionBySkill[0]);
  });

  it('rejects invalid skill keys, fractional points and allocations above the specialty cap', () => {
    const state = createState(createMaid({ skillPoints: 2, skills: { service: 9, guestCare: 0, emergency: 0 } }));
    const capped = gameReducer(state, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: state.maids[0].id, skill: 'service' });
    expect(capped.maids[0].skills.service).toBe(10);
    expect(capped.maids[0].skillPoints).toBe(1);
    expect(gameReducer(capped, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: state.maids[0].id, skill: 'service' })).toBe(capped);

    const fractional = createState(createMaid({ skillPoints: 0.5 }));
    expect(gameReducer(fractional, { type: 'ALLOCATE_MAID_SKILL_POINT', maidId: fractional.maids[0].id, skill: 'guestCare' })).toBe(fractional);
    const invalid = gameReducer(state, {
      type: 'ALLOCATE_MAID_SKILL_POINT',
      maidId: state.maids[0].id,
      skill: 'unknown' as MaidSkillKey,
    });
    expect(invalid.maids).toEqual(state.maids);
    expect(invalid.notifications.at(-1)?.type).toBe('warning');
  });

  it('charges the current specialty price and permits one directed training per maid per day', () => {
    const state = createState(createMaid({ skills: { service: 2, guestCare: 0, emergency: 0 } }));
    state.isPaused = true;
    expect(getTrainingCost(state.maids[0], 'service')).toBe(200);
    const next = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'service' });

    expect(next.maids[0]).toMatchObject({
      stamina: 100 - TRAINING_STAMINA_COST,
      fatigue: TRAINING_FATIGUE_COST,
      experience: TRAINING_EXPERIENCE,
      lastTrainingDay: 1,
    });
    expect(next.maids[0].skills.service).toBe(3);
    expect(next.finance).toMatchObject({ gold: 800, dailyExpenses: 200 });
    const duplicate = gameReducer(next, { type: 'TRAIN_MAID_SKILL', maidId: next.maids[0].id, skill: 'emergency' });
    expect(duplicate.maids).toEqual(next.maids);
    expect(duplicate.finance).toEqual(next.finance);
    expect(duplicate.notifications.at(-1)?.message).toContain('今天已经');
  });

  const blockedCases: { name: string; change: (state: GameState) => void; reason: string }[] = [
    { name: 'insufficient gold', change: (state) => { state.finance.gold = 119; }, reason: '金币不足' },
    { name: 'low stamina', change: (state) => { state.maids[0].stamina = 39; }, reason: '体力不足' },
    { name: 'high fatigue', change: (state) => { state.maids[0].fatigue = 71; }, reason: '疲劳过高' },
    { name: 'working maid', change: (state) => { state.maids[0].status.isWorking = true; }, reason: '正在接待' },
    { name: 'bound maid', change: (state) => { state.maids[0].status.servingCustomerId = 'customer'; }, reason: '正在接待' },
    {
      name: 'customer binding',
      change: (state) => { state.customers = [{ ...createCustomer(), status: 'waiting_order', servingMaidId: state.maids[0].id }]; },
      reason: '仍绑定着顾客',
    },
    { name: 'maximum specialty', change: (state) => { state.maids[0].skills.service = 10; }, reason: '最高等级' },
    { name: 'closed business', change: (state) => { state.isBusinessHours = false; }, reason: '营业结束' },
  ];

  it.each(blockedCases)('explains blocked training for $name without charging or granting benefits', ({ change, reason }) => {
    const state = createState();
    change(state);
    const before = structuredClone(state);
    expect(getTrainingBlockedReason(state, state.maids[0], 'service')).toContain(reason);
    const next = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'service' });
    expect(next.maids).toEqual(before.maids);
    expect(next.finance).toEqual(before.finance);
    expect(next.notifications.at(-1)?.message).toContain(reason);
  });

  it('allows a resting unbound maid at the stamina and fatigue boundaries and grants level rewards', () => {
    const maid = createMaid({
      experience: 80,
      stamina: 40,
      fatigue: 70,
      status: { isWorking: false, isResting: true, currentTask: null, servingCustomerId: null },
    });
    const state = createState(maid);
    const next = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: maid.id, skill: 'emergency' });

    expect(next.maids[0]).toMatchObject({ level: 2, experience: 20, skillPoints: 1, stamina: 20, fatigue: 78 });
    expect(next.maids[0].status.isResting).toBe(true);
    expect(next.maids[0].skills.emergency).toBe(1);
    expect(next.notifications.some((notification) => notification.id.startsWith('maid_level_up_training_'))).toBe(true);
  });

  it('ignores a completed eating customer binding when the maid has already been released', () => {
    const state = createState();
    state.customers = [{ ...createCustomer(), status: 'eating', servingMaidId: state.maids[0].id }];
    expect(getTrainingBlockedReason(state, state.maids[0], 'guestCare')).toBeNull();
    const next = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'guestCare' });
    expect(next.maids[0].skills.guestCare).toBe(1);
    expect(next.finance.dailyExpenses).toBe(120);
  });

  it('retains the daily training marker across closing and permits training on the next day only once', () => {
    let state = createState();
    state = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'service' });
    state = gameReducer(state, { type: 'END_DAY' });
    const closed = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'guestCare' });
    expect(closed.finance).toEqual(state.finance);
    state = gameReducer(closed, { type: 'START_NEW_DAY' });
    expect(state.day).toBe(2);
    expect(state.maids[0].lastTrainingDay).toBe(1);
    expect(gameReducer(state, { type: 'START_NEW_DAY' })).toBe(state);
    const trained = gameReducer(state, { type: 'TRAIN_MAID_SKILL', maidId: state.maids[0].id, skill: 'guestCare' });
    expect(trained.maids[0].lastTrainingDay).toBe(2);
    expect(trained.maids[0].skills.guestCare).toBe(1);
  });

  it('normalizes legacy training markers and specialty values to nonnegative integers', () => {
    expect(normalizeMaidState(createMaid()).lastTrainingDay).toBe(0);
    expect(normalizeMaidState(createMaid({ lastTrainingDay: 2.8 })).lastTrainingDay).toBe(2);
    expect(normalizeMaidState(createMaid({ lastTrainingDay: -1 })).lastTrainingDay).toBe(0);
    expect(normalizeMaidState(createMaid({ lastTrainingDay: Number.NaN })).lastTrainingDay).toBe(0);
    expect(normalizeMaidState(createMaid({ skillPoints: 1.8, skills: { service: 1.8, guestCare: -1, emergency: 15 } })))
      .toMatchObject({ skillPoints: 1, skills: { service: 1, guestCare: 0, emergency: 10 } });
  });
});
