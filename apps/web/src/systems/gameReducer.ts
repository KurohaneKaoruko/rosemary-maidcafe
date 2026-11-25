import {
  GameState,
  GameAction,
  DailyFinance,
  Season,
  FloatingWindowId,
  Maid,
  MaidSkillKey,
} from '@/types';
import { initialGameState, GAME_CONSTANTS } from '@/data/initialState';
import {
  normalizeMaidState,
  addExperience,
  startService,
  updateMaidMood,
  updateMaidStamina,
  updateServiceProgress as updateMaidServiceProgress,
} from '@/systems/maidSystem';
import { checkAchievements } from '@/systems/achievementSystem';
import { completeService, generateCustomer, generateOrder, getSpawnInterval, handlePatienceTimeout, shouldCustomerLeave, startCustomerService, updateCustomerServiceProgress, updatePatience } from '@/systems/customerSystem';
import { calculateDailyOperatingCost } from '@/systems/financeSystem';
import {
  applyTaskEvent,
  claimTaskReward,
  refreshDailyTasks,
  removeDailyTasks,
} from '@/systems/taskSystem';
import { getAreaUnlockCost, getCafeUpgradeCost, getEquipmentUpgradeCost } from '@/systems/facilitySystem';
import {
  getServiceComboTier,
} from '@/systems/comboSystem';
import {
  applyAutoRestPolicy,
  applyFatigueTick,
  getCurrentShift,
  getServiceProgressMultiplier,
  getSpawnIntervalWithStaffing,
  normalizeRolePriority,
  normalizeStaffingState,
  rollOperationalIncident,
  sortMaidsForService,
  tickStaffingBoost,
} from '@/systems/staffingSystem';
import { normalizeReputation } from '@/utils/formatters';
import { calculateServiceSettlement } from '@/systems/serviceSettlementSystem';
import { createServiceReport, normalizeServiceReport, recordLostCustomer, recordService } from '@/systems/serviceReportSystem';
import {
  getTrainingBlockedReason,
  getTrainingCost,
  MAID_SKILL_DETAILS,
  MAID_SKILL_KEYS,
  TRAINING_EXPERIENCE,
  TRAINING_FATIGUE_COST,
  TRAINING_STAMINA_COST,
} from '@/systems/maidDevelopmentSystem';

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function sanitizeNonNegativeNumber(value: unknown, fallback = 0): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Number(value));
}

function isCustomerStatus(value: unknown): value is GameState['customers'][number]['status'] {
  return (
    value === 'waiting_seat' ||
    value === 'seated' ||
    value === 'ordering' ||
    value === 'waiting_order' ||
    value === 'eating' ||
    value === 'paying' ||
    value === 'leaving'
  );
}

const DEFAULT_OPERATION_COOLDOWNS: GameState['runtime']['operationCooldowns'] = {
  attractCustomersMs: 0,
  comfortGuestsMs: 0,
  serviceRushMs: 0,
  superviseServiceMs: 0,
  motivateMaidMs: 0,
};

const OPERATION_COSTS = {
  attract_customers: 120,
  comfort_guests: 80,
  service_rush: 100,
} as const;

const OPERATION_COOLDOWN_MS = {
  attract_customers: 45_000,
  comfort_guests: 30_000,
  service_rush: 60_000,
} as const;

const COMMAND_COSTS = {
  supervise_service: 35,
  motivate_maid: 55,
} as const;

const COMMAND_COOLDOWN_MS = {
  supervise_service: 15_000,
  motivate_maid: 20_000,
} as const;

function normalizeOperationCooldowns(
  cooldowns: GameState['runtime']['operationCooldowns'] | null | undefined
): GameState['runtime']['operationCooldowns'] {
  return {
    attractCustomersMs: sanitizeNonNegativeNumber(cooldowns?.attractCustomersMs),
    comfortGuestsMs: sanitizeNonNegativeNumber(cooldowns?.comfortGuestsMs),
    serviceRushMs: sanitizeNonNegativeNumber(cooldowns?.serviceRushMs),
    superviseServiceMs: sanitizeNonNegativeNumber(cooldowns?.superviseServiceMs),
    motivateMaidMs: sanitizeNonNegativeNumber(cooldowns?.motivateMaidMs),
  };
}

function reduceOperationCooldowns(
  cooldowns: GameState['runtime']['operationCooldowns'],
  deltaMs: number
): GameState['runtime']['operationCooldowns'] {
  if (deltaMs <= 0) {
    return cooldowns;
  }

  return {
    attractCustomersMs: Math.max(0, cooldowns.attractCustomersMs - deltaMs),
    comfortGuestsMs: Math.max(0, cooldowns.comfortGuestsMs - deltaMs),
    serviceRushMs: Math.max(0, cooldowns.serviceRushMs - deltaMs),
    superviseServiceMs: Math.max(0, cooldowns.superviseServiceMs - deltaMs),
    motivateMaidMs: Math.max(0, cooldowns.motivateMaidMs - deltaMs),
  };
}

function findNextAvailableSeatId(customers: GameState['customers'], maxSeats: number): string | null {
  const occupiedSeats = new Set(
    customers
      .filter((customer) => customer.status !== 'waiting_seat' && Boolean(customer.seatId))
      .map((customer) => customer.seatId)
  );

  for (let i = 1; i <= maxSeats; i += 1) {
    const seatId = `seat-${i}`;
    if (!occupiedSeats.has(seatId)) {
      return seatId;
    }
  }

  return null;
}

function getComboTierLabel(tier: number): string {
  switch (tier) {
    case 4:
      return '神速连击';
    case 3:
      return '大师连击';
    case 2:
      return '高阶连击';
    case 1:
      return '连击';
    default:
      return '连击';
  }
}

/**
 * 计算下一个季节
 */
function getNextSeason(currentSeason: Season): Season {
  const seasons: Season[] = ['spring', 'summer', 'autumn', 'winter'];
  const currentIndex = seasons.indexOf(currentSeason);
  return seasons[(currentIndex + 1) % 4];
}

function isMaidSkillKey(value: unknown): value is MaidSkillKey {
  return typeof value === 'string' && MAID_SKILL_KEYS.includes(value as MaidSkillKey);
}

function resetCustomerToSeated(customer: GameState['customers'][number]) {
  return {
    ...customer,
    status: 'seated' as const,
    serviceProgress: undefined,
    serviceStartTime: undefined,
    servingMaidId: undefined,
  };
}

function releaseMaid(maid: Maid): Maid {
  return {
    ...maid,
    status: {
      ...maid.status,
      isWorking: false,
      currentTask: null,
      servingCustomerId: null,
    },
  };
}

function clearMaidBoundCustomers(
  customers: GameState['customers'],
  maidId: string,
  servingCustomerId: string | null | undefined
) {
  return customers.map((customer) =>
    customer.status === 'waiting_order' &&
    (customer.servingMaidId === maidId || customer.id === servingCustomerId)
      ? resetCustomerToSeated(customer)
      : customer
  );
}

function canAssignService(maid: Maid, customer: GameState['customers'][number], customers: GameState['customers']): boolean {
  return (
    customer.status === 'seated' &&
    customer.servingMaidId == null &&
    !customers.some((candidate) => candidate.status === 'waiting_order' && candidate.id !== customer.id && candidate.servingMaidId === maid.id) &&
    !maid.status.isResting &&
    !maid.status.isWorking &&
    maid.status.servingCustomerId === null &&
    maid.stamina >= 10
  );
}

function notifyState(
  state: GameState,
  type: GameState['notifications'][number]['type'],
  message: string,
  prefix: string
): GameState {
  const timestamp = Date.now();
  return {
    ...state,
    notifications: [
      ...state.notifications,
      { id: `${prefix}_${timestamp}`, type, message, timestamp },
    ].slice(-50),
  };
}

function settleDailyFinances(state: GameState): GameState {
  if (state.finance.history.some((entry) => entry.day === state.day)) {
    return {
      ...state,
      isPaused: true,
      isBusinessHours: false,
      dailySummaryOpen: true,
      time: GAME_CONSTANTS.BUSINESS_END_TIME,
    };
  }

  const dailyOperatingCost = calculateDailyOperatingCost(state.maids, state.facility);
  const dailyFinance: DailyFinance = {
    day: state.day,
    revenue: state.finance.dailyRevenue,
    expenses: state.finance.dailyExpenses + dailyOperatingCost,
    profit: state.finance.dailyRevenue - (state.finance.dailyExpenses + dailyOperatingCost),
  };

  return {
    ...state,
    isPaused: true,
    isBusinessHours: false,
    dailySummaryOpen: true,
    time: GAME_CONSTANTS.BUSINESS_END_TIME,
    finance: {
      ...state.finance,
      gold: Math.max(0, state.finance.gold - dailyOperatingCost),
      history: [...state.finance.history, dailyFinance].slice(-7),
    },
  };
}

function normalizeServiceBindings(maids: Maid[], customers: GameState['customers']) {
  const maidById = new Map(maids.map((maid) => [maid.id, maid] as const));
  const validBindings = new Set<string>();
  const normalizedCustomers = customers.map((customer) => {
    if (customer.status !== 'waiting_order') {
      return customer.servingMaidId ? { ...customer, servingMaidId: undefined } : customer;
    }

    const maid = customer.servingMaidId ? maidById.get(customer.servingMaidId) : undefined;
    if (
      !maid ||
      maid.status.isResting ||
      !maid.status.isWorking ||
      maid.status.servingCustomerId !== customer.id
    ) {
      return resetCustomerToSeated(customer);
    }

    validBindings.add(`${maid.id}:${customer.id}`);
    return customer;
  });
  const normalizedMaids = maids.map((maid) => {
    const customerId = maid.status.servingCustomerId;
    if (validBindings.has(`${maid.id}:${customerId}`)) {
      return maid;
    }
    return customerId || (maid.status.isWorking && maid.status.currentTask === 'serving')
      ? releaseMaid(maid)
      : maid;
  });

  return { maids: normalizedMaids, customers: normalizedCustomers };
}

/**
 * 计算咖啡厅升级成本
 */
function getTopFocusableWindowId(state: GameState): FloatingWindowId | null {
  const focusableWindows = Object.values(state.desktopUI.floatingWindows)
    .filter((windowState) => windowState.open && !windowState.minimized)
    .sort((a, b) => b.zIndex - a.zIndex);

  return focusableWindows.length > 0 ? focusableWindows[0].id : null;
}

/**
 * 计算区域解锁成本
 */


/**
 * 游戏状态 Reducer
 */
export function gameReducer(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    // ==================== 时间控制 ====================
    case 'TICK': {
      // 如果暂停，不推进时间
      if (state.isPaused) {
        return state;
      }

      // 如果不在营业时间，不推进时间
      if (!state.isBusinessHours) {
        return state;
      }

      const deltaMinutes = GAME_CONSTANTS.TIME_INCREMENT;
      const deltaMs = sanitizeNonNegativeNumber(action.deltaTime);
      const currentShift = getCurrentShift(state.time);
      const useNativeStaffing = state.runtime.nativeStaffingPrimed === true;
      const nativeFrame = useNativeStaffing ? state.runtime.nativeStaffingFrame ?? null : null;
      const operationCooldowns = normalizeOperationCooldowns(state.runtime.operationCooldowns);

      const nextRuntime = {
        ...state.runtime,
        customerSpawnMs: sanitizeNonNegativeNumber(state.runtime.customerSpawnMs) + deltaMs,
        customerStatusTicks: { ...(state.runtime.customerStatusTicks ?? {}) },
        customersServedToday: state.runtime.customersServedToday ?? 0,
        customerStreak: state.runtime.customerStreak ?? 0,
        operationCooldowns: reduceOperationCooldowns(operationCooldowns, deltaMs),
        nativeStaffingPrimed: false,
        nativeStaffingFrame: null,
      };

      const baseCustomers = state.customers;

      const notifications = [...state.notifications];
      let reputation = normalizeReputation(state.reputation);
      let tasks = state.tasks;
      let serviceReport = normalizeServiceReport(state.serviceReport, state.day);
      const staffing = useNativeStaffing
        ? normalizeStaffingState(state.staffing)
        : tickStaffingBoost(normalizeStaffingState(state.staffing), deltaMinutes);
      let activeIncident = state.activeIncident;
      let incidentHistory = [...state.incidentHistory];

      if (activeIncident && !useNativeStaffing) {
        const remainingMinutes = activeIncident.remainingMinutes - deltaMinutes;
        if (remainingMinutes <= 0) {
          notifications.push({
            id: `incident_expired_${activeIncident.id}_${Date.now()}`,
            type: 'info',
            message: `${activeIncident.icon} ${activeIncident.title} 已结束`,
            timestamp: Date.now(),
          });
          activeIncident = null;
        } else {
          activeIncident = {
            ...activeIncident,
            remainingMinutes,
          };
        }
      }

      const maidsById = new Map(state.maids.map(m => [m.id, m] as const));
      const customersById = new Map(baseCustomers.map(c => [c.id, c] as const));

      if (
        nativeFrame &&
        nativeFrame.customerStatusTicks &&
        nativeFrame.customerStatusUpdates &&
        Array.isArray(nativeFrame.removedCustomerIds)
      ) {
        nextRuntime.customerStatusTicks = {};
        for (const [customerId, tick] of Object.entries(nativeFrame.customerStatusTicks)) {
          const safeTick = Number.isFinite(tick) ? Math.max(1, Math.min(8, Math.floor(tick))) : 1;
          nextRuntime.customerStatusTicks[customerId] = safeTick;
        }

        for (const [customerId, nextStatus] of Object.entries(nativeFrame.customerStatusUpdates)) {
          if (!isCustomerStatus(nextStatus)) {
            continue;
          }
          const customer = customersById.get(customerId);
          if (!customer) {
            continue;
          }
          customersById.set(customerId, { ...customer, status: nextStatus });
        }

        for (const customerId of nativeFrame.removedCustomerIds) {
          customersById.delete(customerId);
          delete nextRuntime.customerStatusTicks[customerId];
        }
      } else {
        for (const customer of [...customersById.values()]) {
          if (customer.status === 'eating' || customer.status === 'paying' || customer.status === 'leaving') {
            const defaultTicks = customer.status === 'eating' ? 2 : 1;
            const current = nextRuntime.customerStatusTicks[customer.id] ?? defaultTicks;
            const remaining = current - 1;

            if (remaining > 0) {
              nextRuntime.customerStatusTicks[customer.id] = remaining;
              continue;
            }

            if (customer.status === 'eating') {
              customersById.set(customer.id, { ...customer, status: 'paying' });
              nextRuntime.customerStatusTicks[customer.id] = 1;
              continue;
            }

            if (customer.status === 'paying') {
              customersById.set(customer.id, { ...customer, status: 'leaving' });
              nextRuntime.customerStatusTicks[customer.id] = 1;
              continue;
            }

            customersById.delete(customer.id);
            delete nextRuntime.customerStatusTicks[customer.id];
            continue;
          }

          delete nextRuntime.customerStatusTicks[customer.id];
        }
      }

      if (!useNativeStaffing) {
        for (const maid of maidsById.values()) {
        const wasResting = maid.status.isResting;
        const updatedStamina = updateMaidStamina(maid, deltaMinutes);
        const updatedMood = updateMaidMood(updatedStamina, deltaMinutes);
        const updatedFatigue = applyFatigueTick(updatedMood, deltaMinutes, staffing);
        const updated = applyAutoRestPolicy(updatedFatigue, staffing);

        if (updated.stamina <= 0 && !updated.status.isResting) {
          maidsById.set(maid.id, {
            ...updated,
            stamina: 0,
            status: {
              isWorking: false,
              isResting: true,
              currentTask: null,
              servingCustomerId: null,
            },
          });
          notifications.push({
            id: `maid_exhausted_${maid.id}_${Date.now()}`,
            type: 'warning',
            message: `${maid.name} 体力耗尽，已自动安排休息`,
            timestamp: Date.now(),
          });
          continue;
        }

        if (!wasResting && updated.status.isResting) {
          notifications.push({
            id: `maid_auto_rest_${maid.id}_${Date.now()}`,
            type: 'info',
            message: `${maid.name} 触发自动轮休`,
            timestamp: Date.now(),
          });
        }

        if (wasResting && !updated.status.isResting) {
          notifications.push({
            id: `maid_auto_resume_${maid.id}_${Date.now()}`,
            type: 'success',
            message: `${maid.name} 状态恢复，已可重新排班`,
            timestamp: Date.now(),
          });
        }

        if (
          updated.stamina !== maid.stamina ||
          updated.mood !== maid.mood ||
          updated.fatigue !== maid.fatigue ||
          updated.status.isResting !== maid.status.isResting ||
          updated.status.isWorking !== maid.status.isWorking
        ) {
          maidsById.set(maid.id, updated);
        }
        }
      }

      for (const customer of customersById.values()) {
        if (customer.status === 'leaving' || customer.status === 'paying' || customer.status === 'eating') {
          continue;
        }

        const nativeCustomerProfile = nativeFrame?.customerProfiles?.[customer.id];
        const updatedCustomer = nativeCustomerProfile
          ? {
              ...customer,
              patience: clamp(nativeCustomerProfile.nextPatience, 0, 100),
            }
          : updatePatience(customer, deltaMinutes);

        const shouldLeaveNow = nativeCustomerProfile?.shouldLeave ?? shouldCustomerLeave(updatedCustomer);
        if (shouldLeaveNow) {
          const fallbackTimeout = nativeCustomerProfile ? null : handlePatienceTimeout(updatedCustomer);
          const reputationPenalty = nativeCustomerProfile?.reputationPenalty ?? fallbackTimeout?.reputationPenalty ?? 0;
          const leavingCustomer = nativeCustomerProfile
            ? { ...updatedCustomer, satisfaction: 0, status: 'leaving' as const }
            : (fallbackTimeout?.customer ?? updatedCustomer);
          const previousStreak = nextRuntime.customerStreak ?? 0;
          const degradedStreak = Math.max(0, previousStreak - 3);
          reputation = normalizeReputation(reputation - reputationPenalty);
          for (const relatedMaid of maidsById.values()) {
            if (relatedMaid.status.servingCustomerId === customer.id) {
              maidsById.set(relatedMaid.id, releaseMaid(relatedMaid));
            }
          }
          customersById.set(customer.id, { ...leavingCustomer, servingMaidId: undefined });
          serviceReport = recordLostCustomer(serviceReport);
          nextRuntime.customerStatusTicks[customer.id] = 1;
          nextRuntime.customerStreak = degradedStreak;
          notifications.push({
            id: `patience_timeout_${customer.id}_${Date.now()}`,
            type: 'warning',
            message: `${customer.name} 因等待太久而离开了，声望 -${reputationPenalty}`,
            timestamp: Date.now(),
          });
          if (previousStreak >= 3 && degradedStreak < previousStreak) {
            notifications.push({
              id: `combo_drop_${customer.id}_${Date.now()}`,
              type: 'info',
              message: `连击中断：${previousStreak} -> ${degradedStreak}`,
              timestamp: Date.now(),
            });
          }
          continue;
        }

        if (updatedCustomer.patience !== customer.patience) {
          customersById.set(customer.id, updatedCustomer);
        }
      }

      let completedServiceCount = 0;
      let completedVipCount = 0;
      let completedGoldTotal = 0;
      let completedTipTotal = 0;
      let completedReputationTotal = 0;
      let maxCompletedSatisfaction = 0;
      let completedPerfectCount = 0;

      const customersListForProgress = [...customersById.values()];
      const waitingCountForProgress = customersListForProgress.filter(
        (customer) => customer.status === 'seated' || customer.status === 'waiting_order'
      ).length;
      for (const customer of customersListForProgress) {
        if (customer.status !== 'waiting_order') {
          continue;
        }

        const maid = customer.servingMaidId ? maidsById.get(customer.servingMaidId) : undefined;
        if (
          !maid ||
          !maid.status.isWorking ||
          maid.status.isResting ||
          maid.status.servingCustomerId !== customer.id
        ) {
          if (maid?.status.servingCustomerId === customer.id) {
            maidsById.set(maid.id, releaseMaid(maid));
          }
          const linkedMaid = [...maidsById.values()].find(
            (candidate) => candidate.status.servingCustomerId === customer.id
          );
          if (linkedMaid) {
            maidsById.set(linkedMaid.id, releaseMaid(linkedMaid));
          }
          customersById.set(customer.id, resetCustomerToSeated(customer));
          continue;
        }

        const currentProgress = customer.serviceProgress ?? 0;
        const nativeProgressUpdate = nativeFrame?.serviceProgressUpdates?.[customer.id];
        const nativeProfile = nativeFrame?.maidProfiles?.[maid.id];
        const newProgress = nativeProgressUpdate
          ? clamp(
              Math.max(currentProgress, nativeProgressUpdate.nextProgress),
              0,
              100
            )
          : (() => {
              const progressMultiplier =
                nativeProfile?.serviceProgressMultiplier ??
                getServiceProgressMultiplier(
                  maid,
                  currentShift,
                  waitingCountForProgress,
                  staffing
                );
              const fallbackBaseDelta = Math.max(
                0,
                updateMaidServiceProgress(maid, currentProgress, deltaMinutes) - currentProgress
              );
              const baseDelta = nativeProfile?.baseServiceProgressDelta ?? fallbackBaseDelta;
              return Math.min(currentProgress + baseDelta * progressMultiplier, 100);
            })();
        const serviceCompleted = newProgress >= 100;
        if (serviceCompleted) {
          const streakBefore = nextRuntime.customerStreak ?? 0;
          const comboTierBefore = getServiceComboTier(streakBefore);
          const settlement = calculateServiceSettlement(maid, customer, 0, staffing, streakBefore);
          const { satisfaction, rewards } = settlement;
          completedServiceCount += 1;
          if (customer.type === 'vip') {
            completedVipCount += 1;
          }
          completedGoldTotal += rewards.gold;
          completedTipTotal += rewards.tip;
          completedReputationTotal += rewards.reputation;
          maxCompletedSatisfaction = Math.max(maxCompletedSatisfaction, satisfaction);
          if (satisfaction >= 90) {
            completedPerfectCount += 1;
          }

          const experiencedMaid = addExperience(maid, rewards.maidExperience);
          maidsById.set(maid.id, releaseMaid(experiencedMaid));
          if (experiencedMaid.level > maid.level) {
            notifications.push({
              id: `maid_level_up_${maid.id}_${customer.id}_${Date.now()}`,
              type: 'success',
              message: `${maid.name} 升至 Lv.${experiencedMaid.level}，获得技能点`,
              timestamp: Date.now(),
            });
          }

          customersById.set(customer.id, {
            ...completeService(settlement.customer),
            servingMaidId: undefined,
          });
          serviceReport = recordService(
            serviceReport,
            maid,
            satisfaction,
            rewards.tip,
            rewards.maidExperience
          );
          nextRuntime.customerStatusTicks[customer.id] = 2;
          nextRuntime.customersServedToday = (nextRuntime.customersServedToday ?? 0) + 1;
          nextRuntime.customerStreak = streakBefore + 1;
          const comboTierAfter = getServiceComboTier(nextRuntime.customerStreak);
          if (comboTierAfter > comboTierBefore) {
            notifications.push({
              id: `combo_up_${customer.id}_${Date.now()}`,
              type: 'success',
              message: `🔥 ${getComboTierLabel(comboTierAfter)}达成！当前连击 ${nextRuntime.customerStreak}`,
              timestamp: Date.now(),
            });
          }
        } else {
          customersById.set(customer.id, updateCustomerServiceProgress(customer, newProgress));
        }
      }

      if (completedServiceCount > 0) {
        const revenueDelta = completedGoldTotal + completedTipTotal;
        const nextTotalCustomersServed = state.statistics.totalCustomersServed + completedServiceCount;
        const nextTotalRevenue = state.statistics.totalRevenue + revenueDelta;

        tasks = applyTaskEvent(tasks, { type: 'serve_customers', amount: completedServiceCount });
        if (completedVipCount > 0) {
          tasks = applyTaskEvent(tasks, { type: 'serve_vip', amount: completedVipCount });
        }
        tasks = applyTaskEvent(tasks, { type: 'earn_gold', amount: revenueDelta });
        if (completedTipTotal > 0) {
          tasks = applyTaskEvent(tasks, { type: 'earn_tips', amount: completedTipTotal });
        }
        tasks = applyTaskEvent(tasks, { type: 'maintain_satisfaction', value: maxCompletedSatisfaction });
        tasks = applyTaskEvent(tasks, { type: 'total_revenue', amount: nextTotalRevenue });
        tasks = applyTaskEvent(tasks, { type: 'total_customers', amount: nextTotalCustomersServed });

        state = {
          ...state,
          finance: {
            ...state.finance,
            gold: state.finance.gold + revenueDelta,
            dailyRevenue: state.finance.dailyRevenue + revenueDelta,
          },
          statistics: {
            ...state.statistics,
            totalCustomersServed: nextTotalCustomersServed,
            totalRevenue: nextTotalRevenue,
            totalTipsEarned: state.statistics.totalTipsEarned + completedTipTotal,
            perfectServicesCount: state.statistics.perfectServicesCount + completedPerfectCount,
          },
          serviceReport,
        };

        reputation = normalizeReputation(reputation + completedReputationTotal);
      }

      const nativeAssignments = Array.isArray(nativeFrame?.serviceAssignments)
        ? nativeFrame.serviceAssignments
        : null;
      if (nativeAssignments) {
        const assignedMaidIds = new Set<string>();
        const assignedCustomerIds = new Set<string>();
        for (const assignment of nativeAssignments) {
          const maidId = typeof assignment?.maidId === 'string' ? assignment.maidId : '';
          const customerId = typeof assignment?.customerId === 'string' ? assignment.customerId : '';
          if (!maidId || !customerId) {
            continue;
          }
          if (assignedMaidIds.has(maidId) || assignedCustomerIds.has(customerId)) {
            continue;
          }

          const maid = maidsById.get(maidId);
          const customer = customersById.get(customerId);
          if (!maid || !customer || customer.status !== 'seated') {
            continue;
          }
          if (!canAssignService(maid, customer, [...customersById.values()])) {
            continue;
          }

          maidsById.set(maid.id, startService(maid, customer.id));
          customersById.set(customer.id, startCustomerService(customer, maid.id));
          assignedMaidIds.add(maidId);
          assignedCustomerIds.add(customerId);
        }
      } else {
        const waitingCustomers = [...customersById.values()].filter(
          (customer) => customer.status === 'seated' && customer.servingMaidId == null
        );
        if (waitingCustomers.length > 0) {
          const availableMaids = [...maidsById.values()].filter(
              m =>
                !m.status.isResting &&
                !m.status.isWorking &&
                m.status.servingCustomerId === null &&
                m.stamina >= 10 &&
                ![...customersById.values()].some((customer) => customer.status === 'waiting_order' && customer.servingMaidId === m.id)
          );

          if (availableMaids.length > 0) {
            const sortedMaids =
              nativeFrame && nativeFrame.maidProfiles
                ? [...availableMaids]
                    .filter((maid) => {
                      const profile = nativeFrame.maidProfiles[maid.id];
                      return profile ? profile.roleAllowed : true;
                    })
                    .sort((a, b) => {
                      const scoreA = nativeFrame.maidProfiles[a.id]?.serviceScore ?? Number.NEGATIVE_INFINITY;
                      const scoreB = nativeFrame.maidProfiles[b.id]?.serviceScore ?? Number.NEGATIVE_INFINITY;
                      return scoreB - scoreA;
                    })
                : sortMaidsForService(
                    availableMaids,
                    currentShift,
                    staffing,
                    waitingCustomers.length
                  );
            const sortedCustomers = [...waitingCustomers].sort((a, b) => a.patience - b.patience);
            const assignCount = Math.min(sortedMaids.length, sortedCustomers.length);

            for (let i = 0; i < assignCount; i++) {
              const maid = sortedMaids[i];
              const customer = sortedCustomers[i];
              if (!canAssignService(maid, customer, [...customersById.values()])) {
                continue;
              }
              maidsById.set(maid.id, startService(maid, customer.id));
              customersById.set(customer.id, startCustomerService(customer, maid.id));
            }
          }
        }
      }

      const activeCustomers = [...customersById.values()].filter(c => c.status !== 'waiting_seat' && c.seatId);
      const occupiedSeats = new Set(activeCustomers.map(c => c.seatId));

      const baseSpawnInterval = getSpawnInterval(reputation, state.facility.cafeLevel);
      const rawSpawnIntervalMs =
        nativeFrame?.spawnIntervalMs ??
        getSpawnIntervalWithStaffing(
          baseSpawnInterval,
          state.day,
          currentShift,
          staffing
        );
      const spawnIntervalMs =
        Number.isFinite(rawSpawnIntervalMs) && rawSpawnIntervalMs > 0
          ? rawSpawnIntervalMs
          : baseSpawnInterval;
      let spawnMs = sanitizeNonNegativeNumber(nextRuntime.customerSpawnMs);
      const nativeCandidates = nativeFrame?.spawnCandidates ?? [];

      let spawnCount = 0;
      while (spawnMs >= spawnIntervalMs && spawnCount < 3) {
        if (occupiedSeats.size >= state.facility.maxSeats) {
          break;
        }

        let seatId: string | null = null;
        for (let i = 1; i <= state.facility.maxSeats; i++) {
          const candidate = `seat-${i}`;
          if (!occupiedSeats.has(candidate)) {
            seatId = candidate;
            break;
          }
        }

        if (!seatId) {
          break;
        }

        const nativeSpawn = nativeCandidates[spawnCount];
        if (nativeSpawn) {
          const safeType =
            nativeSpawn.type === 'vip' ||
            nativeSpawn.type === 'critic' ||
            nativeSpawn.type === 'group' ||
            nativeSpawn.type === 'regular'
              ? nativeSpawn.type
              : 'regular';

          customersById.set(nativeSpawn.id, {
            id: nativeSpawn.id,
            type: safeType,
            name: nativeSpawn.name,
            avatar: nativeSpawn.avatar,
            order: {
              items: nativeSpawn.order.items.map((item) => ({
                menuItemId: item.menuItemId,
                quantity: Math.max(1, Math.floor(item.quantity)),
                prepared: Boolean(item.prepared),
              })),
              totalPrice: Math.max(0, nativeSpawn.order.totalPrice),
              preparedItems: Array.isArray(nativeSpawn.order.preparedItems)
                ? [...nativeSpawn.order.preparedItems]
                : [],
            },
            patience: clamp(nativeSpawn.patience, 0, 100),
            satisfaction: clamp(nativeSpawn.satisfaction, 0, 100),
            status: 'seated',
            arrivalTime: nativeSpawn.arrivalTime || Date.now(),
            seatId,
          });
        } else {
          const newCustomer = generateCustomer(reputation, state.season);
          const order = generateOrder(newCustomer, state.menuItems, state.season);

          customersById.set(newCustomer.id, {
            ...newCustomer,
            order,
            seatId,
            status: 'seated',
          });
        }

        occupiedSeats.add(seatId);
        spawnMs -= spawnIntervalMs;
        spawnCount += 1;
      }

      const finalCustomers = [...customersById.values()];
      const waitingCountForIncident = finalCustomers.filter(
        (customer) => customer.status === 'seated' || customer.status === 'waiting_order'
      ).length;

      if (!activeIncident && !useNativeStaffing) {
        const rolledIncident = rollOperationalIncident(
          state.day,
          currentShift,
          waitingCountForIncident,
          false
        );
        if (rolledIncident) {
          activeIncident = rolledIncident;
          incidentHistory = [...incidentHistory, rolledIncident].slice(-20);
          notifications.push({
            id: `incident_trigger_${rolledIncident.id}`,
            type: 'warning',
            message: `${rolledIncident.icon} ${rolledIncident.title}（请前往女仆管理处理）`,
            timestamp: Date.now(),
          });
        }
      }

      const unlockedIds = checkAchievements(state.statistics, state.achievements, state);
      let achievements = state.achievements;
      let achievementRewardGold = 0;
      for (const id of unlockedIds) {
        const achievement = achievements.find(a => a.id === id);
        if (!achievement || achievement.unlocked) {
          continue;
        }
        achievements = achievements.map(a => a.id === id ? { ...a, unlocked: true, unlockedDate: Date.now() } : a);
        achievementRewardGold += achievement.reward;
        notifications.push({
          id: `achievement_${id}_${Date.now()}`,
          type: 'achievement',
          message: `🏆 成就解锁：${achievement.name}！奖励 ${achievement.reward} 金币`,
          timestamp: Date.now(),
        });
      }

      const newTime = state.time + deltaMinutes;
      const time = Math.min(newTime, GAME_CONSTANTS.BUSINESS_END_TIME);
      const isClosingTick = time >= GAME_CONSTANTS.BUSINESS_END_TIME;

      const intermediateState: GameState = {
        ...state,
        time,
        isBusinessHours: !isClosingTick,
        runtime: {
          ...nextRuntime,
          customerSpawnMs: spawnMs,
        },
        maids: [...maidsById.values()],
        customers: finalCustomers,
        staffing,
        activeIncident,
        incidentHistory,
        achievements,
        tasks,
        serviceReport,
        finance: {
          ...state.finance,
          gold: state.finance.gold + achievementRewardGold,
        },
        reputation,
        notifications,
      };

      if (!isClosingTick) {
        return intermediateState;
      }
      return settleDailyFinances(intermediateState);
    }

    case 'TOGGLE_PAUSE': {
      return {
        ...state,
        isPaused: !state.isPaused,
      };
    }

    case 'SET_GAME_SPEED': {
      return {
        ...state,
        gameSpeed: action.speed,
      };
    }

    case 'END_DAY': {
      if (!state.isBusinessHours || state.finance.history.some((entry) => entry.day === state.day)) {
        return state;
      }
      return settleDailyFinances(state);
    }

    case 'START_NEW_DAY': {
      if (state.isBusinessHours && state.time < GAME_CONSTANTS.BUSINESS_END_TIME) {
        return state;
      }

      const newDay = state.day + 1;
      
      // 检查是否需要切换季节
      const newSeason = newDay % GAME_CONSTANTS.DAYS_PER_SEASON === 1 && newDay > 1
        ? getNextSeason(state.season)
        : state.season;

      return {
        ...state,
        day: newDay,
        time: GAME_CONSTANTS.BUSINESS_START_TIME,
        season: newSeason,
        isPaused: true,
        isBusinessHours: true,
        dailySummaryOpen: false,
        runtime: {
          ...state.runtime,
          customerSpawnMs: 0,
          customerStatusTicks: {},
          customersServedToday: 0,
          customerStreak: 0,
          operationCooldowns: { ...DEFAULT_OPERATION_COOLDOWNS },
          nativeStaffingPrimed: false,
          nativeStaffingFrame: null,
        },
        customers: [], // 清空顾客
        tasks: refreshDailyTasks(state.tasks, newDay),
        activeIncident: null,
        staffing: {
          ...state.staffing,
          activeBoost: null,
        },
        finance: {
          ...state.finance,
          dailyRevenue: 0,
          dailyExpenses: 0,
        },
        statistics: {
          ...state.statistics,
          totalDaysPlayed: state.statistics.totalDaysPlayed + 1,
        },
        serviceReport: createServiceReport(newDay),
        // 新的一天：状态重置，但保留疲劳体系带来的连续经营压力
        maids: state.maids.map((maid) => {
          const normalized = normalizeMaidState(maid);
          const fatigue = clamp(
            normalized.fatigue - (normalized.status.isResting ? 38 : 28),
            0,
            100
          );
          const consecutiveWorkDays =
            normalized.fatigue >= 55
              ? normalized.consecutiveWorkDays + 1
              : Math.max(0, normalized.consecutiveWorkDays - 1);

          return {
            ...normalized,
            fatigue,
            consecutiveWorkDays,
            stamina: clamp(normalized.stamina + 52 - normalized.fatigue * 0.35, 40, 100),
            mood: clamp(normalized.mood + 38 - normalized.fatigue * 0.2, 35, 100),
            status: {
              isWorking: false,
              isResting: false,
              currentTask: null,
              servingCustomerId: null,
            },
          };
        }),
      };
    }

    // ==================== 女仆管理 ====================
    case 'HIRE_MAID': {
      // 检查是否达到最大女仆数
      const maxMaids = state.facility.cafeLevel + 2; // 基础2 + 等级
      if (state.maids.length >= maxMaids) {
        return state;
      }

      return {
        ...state,
        maids: [...state.maids, normalizeMaidState(action.maid)],
        tasks: applyTaskEvent(state.tasks, { type: 'hire_maids', amount: 1 }),
        statistics: {
          ...state.statistics,
          maidsHired: state.statistics.maidsHired + 1,
        },
      };
    }

    case 'FIRE_MAID': {
      const maid = state.maids.find((candidate) => candidate.id === action.maidId);
      if (!maid) {
        return state;
      }

      return {
        ...state,
        maids: state.maids.filter(maid => maid.id !== action.maidId),
        customers: clearMaidBoundCustomers(state.customers, maid.id, maid.status.servingCustomerId),
        selectedMaidId: state.selectedMaidId === action.maidId ? null : state.selectedMaidId,
      };
    }

    case 'ASSIGN_ROLE': {
      return {
        ...state,
        maids: state.maids.map(maid =>
          maid.id === action.maidId
            ? { ...maid, role: action.role }
            : maid
        ),
      };
    }

    case 'UPDATE_MAID': {
      return {
        ...state,
        maids: state.maids.map(maid =>
          maid.id === action.maidId
            ? { ...maid, ...action.updates }
            : maid
        ),
      };
    }

    case 'TOGGLE_MAID_REST': {
      const maid = state.maids.find((candidate) => candidate.id === action.maidId);
      if (!maid) {
        return state;
      }

      return {
        ...state,
        maids: state.maids.map(maid =>
          maid.id === action.maidId
            ? {
                ...maid,
                status: {
                  ...maid.status,
                  isResting: !maid.status.isResting,
                  isWorking: false,
                  currentTask: null,
                  servingCustomerId: null,
                },
              }
            : maid
        ),
        customers: clearMaidBoundCustomers(state.customers, maid.id, maid.status.servingCustomerId),
      };
    }

    case 'SET_MAID_SHIFT': {
      return {
        ...state,
        maids: state.maids.map((maid) =>
          maid.id === action.maidId
            ? { ...maid, preferredShift: action.shift }
            : maid
        ),
      };
    }

    case 'SET_SHIFT_ROLE_PRIORITY': {
      const rolePriority = normalizeRolePriority(action.rolePriority);
      return {
        ...state,
        staffing: {
          ...state.staffing,
          shifts: {
            ...state.staffing.shifts,
            [action.shift]: {
              ...state.staffing.shifts[action.shift],
              rolePriority,
            },
          },
        },
      };
    }

    case 'TOGGLE_SHIFT_CROSS_ROLE': {
      return {
        ...state,
        staffing: {
          ...state.staffing,
          shifts: {
            ...state.staffing.shifts,
            [action.shift]: {
              ...state.staffing.shifts[action.shift],
              allowCrossRole: !state.staffing.shifts[action.shift].allowCrossRole,
            },
          },
        },
      };
    }

    case 'UPDATE_AUTO_REST_CONFIG': {
      const nextAutoRest = {
        ...state.staffing.autoRest,
        ...action.config,
      };
      return {
        ...state,
        staffing: {
          ...state.staffing,
          autoRest: {
            ...nextAutoRest,
            staminaThreshold: clamp(nextAutoRest.staminaThreshold, 10, 80),
            moodThreshold: clamp(nextAutoRest.moodThreshold, 10, 80),
            fatigueThreshold: clamp(nextAutoRest.fatigueThreshold, 20, 95),
          },
        },
      };
    }

    case 'ALLOCATE_MAID_SKILL_POINT': {
      if (!isMaidSkillKey(action.skill)) {
        return notifyState(state, 'warning', '技能专长无效，未分配技能点', 'skill_point_invalid');
      }
      const targetMaid = state.maids.find((maid) => maid.id === action.maidId);
      if (!targetMaid || !Number.isInteger(targetMaid.skillPoints) || targetMaid.skillPoints < 1) {
        return state;
      }
      const currentLevel = targetMaid.skills[action.skill];
      if (!Number.isInteger(currentLevel) || currentLevel < 0 || currentLevel >= 10) {
        return state;
      }

      return {
        ...state,
        maids: state.maids.map((maid) => {
          if (maid.id !== action.maidId) {
            return maid;
          }

          return {
            ...maid,
            skillPoints: maid.skillPoints - 1,
            skills: {
              ...maid.skills,
              [action.skill]: currentLevel + 1,
            },
          };
        }),
        notifications: [
          ...state.notifications,
          {
            id: `skill_point_${targetMaid.id}_${action.skill}_${Date.now()}`,
            type: 'success' as const,
            message: `${targetMaid.name} 的${MAID_SKILL_DETAILS[action.skill].label}提升至 ${currentLevel + 1} 级`,
            timestamp: Date.now(),
          },
        ].slice(-50),
      };
    }

    case 'TRAIN_MAID_SKILL': {
      if (!isMaidSkillKey(action.skill)) {
        return notifyState(state, 'warning', '研修失败：技能专长无效', 'maid_training_invalid');
      }
      const maid = state.maids.find((candidate) => candidate.id === action.maidId);
      if (!maid) {
        return notifyState(state, 'warning', '研修失败：找不到这名女仆', 'maid_training_missing');
      }
      const blockedReason = getTrainingBlockedReason(state, maid, action.skill);
      if (blockedReason) {
        return notifyState(state, 'warning', `研修失败：${blockedReason}`, `maid_training_blocked_${maid.id}`);
      }

      const cost = getTrainingCost(maid, action.skill);
      const experiencedMaid = addExperience(
        {
          ...maid,
          stamina: clamp(maid.stamina - TRAINING_STAMINA_COST, 0, 100),
          fatigue: clamp(maid.fatigue + TRAINING_FATIGUE_COST, 0, 100),
          lastTrainingDay: state.day,
          skills: {
            ...maid.skills,
            [action.skill]: maid.skills[action.skill] + 1,
          },
        },
        TRAINING_EXPERIENCE
      );
      const skillLabel = MAID_SKILL_DETAILS[action.skill].label;
      const notifications = [
        ...state.notifications,
        {
          id: `maid_training_${maid.id}_${state.day}_${action.skill}_${Date.now()}`,
          type: 'success' as const,
          message: `${maid.name} 完成${skillLabel}研修，专长提升至 ${experiencedMaid.skills[action.skill]} 级`,
          timestamp: Date.now(),
        },
      ];
      if (experiencedMaid.level > maid.level) {
        notifications.push({
          id: `maid_level_up_training_${maid.id}_${state.day}_${Date.now()}`,
          type: 'success',
          message: `${maid.name} 升至 Lv.${experiencedMaid.level}，获得技能点`,
          timestamp: Date.now(),
        });
      }

      return {
        ...state,
        maids: state.maids.map((candidate) => candidate.id === maid.id ? experiencedMaid : candidate),
        finance: {
          ...state.finance,
          gold: state.finance.gold - cost,
          dailyExpenses: state.finance.dailyExpenses + cost,
        },
        notifications: notifications.slice(-50),
      };
    }

    // ==================== 顾客管理 ====================
    case 'SPAWN_CUSTOMER': {
      return {
        ...state,
        customers: [...state.customers, action.customer],
      };
    }

    case 'UPDATE_CUSTOMER': {
      return {
        ...state,
        customers: state.customers.map(customer =>
          customer.id === action.customerId
            ? { ...customer, ...action.updates }
            : customer
        ),
      };
    }

    case 'REMOVE_CUSTOMER': {
      return {
        ...state,
        customers: state.customers.filter(customer => customer.id !== action.customerId),
        maids: state.maids.map((maid) =>
          maid.status.servingCustomerId === action.customerId ? releaseMaid(maid) : maid
        ),
        selectedCustomerId: state.selectedCustomerId === action.customerId ? null : state.selectedCustomerId,
      };
    }

    case 'SERVE_CUSTOMER':
    case 'START_SERVICE': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }
      const maid = state.maids.find(m => m.id === action.maidId);
      const customer = state.customers.find(c => c.id === action.customerId);
      
      if (!maid || !customer || !canAssignService(maid, customer, state.customers)) {
        return state;
      }

      const updatedMaid = startService(maid, action.customerId);
      const updatedCustomer = startCustomerService(customer, action.maidId);

      return {
        ...state,
        maids: state.maids.map(m => m.id === action.maidId ? updatedMaid : m),
        customers: state.customers.map(c => c.id === action.customerId ? updatedCustomer : c),
      };
    }

    case 'UPDATE_SERVICE_PROGRESS': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }
      const maid = state.maids.find(m => m.id === action.maidId);
      const customer = state.customers.find(c => c.id === action.customerId);
      
      if (
        !maid ||
        !customer ||
        customer.status !== 'waiting_order' ||
        customer.serviceProgress === undefined ||
        customer.servingMaidId !== maid.id ||
        maid.status.servingCustomerId !== customer.id ||
        !maid.status.isWorking ||
        maid.status.isResting
      ) {
        return state;
      }

      const newProgress = updateMaidServiceProgress(maid, customer.serviceProgress, GAME_CONSTANTS.TIME_INCREMENT);
      const updatedCustomer = updateCustomerServiceProgress(customer, newProgress);

      return {
        ...state,
        customers: state.customers.map(c => c.id === action.customerId ? updatedCustomer : c),
      };
    }

    case 'COMPLETE_SERVICE': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }
      const maid = state.maids.find(m => m.id === action.maidId);
      const customer = state.customers.find(c => c.id === action.customerId);
      
      if (
        !maid ||
        !customer ||
        customer.status !== 'waiting_order' ||
        !Number.isFinite(customer.serviceProgress) ||
        (customer.serviceProgress ?? 0) < 100 ||
        customer.servingMaidId !== maid.id ||
        maid.status.servingCustomerId !== customer.id ||
        !maid.status.isWorking ||
        maid.status.isResting
      ) {
        return state;
      }

      const streakBefore = state.runtime.customerStreak ?? 0;
      const comboTierBefore = getServiceComboTier(streakBefore);
      const settlement = calculateServiceSettlement(maid, customer, 0, state.staffing, streakBefore);
      const { satisfaction, rewards } = settlement;
      const streakAfter = streakBefore + 1;
      const comboTierAfter = getServiceComboTier(streakAfter);
      const notifications =
        comboTierAfter > comboTierBefore
          ? [
              ...state.notifications,
              {
                id: `combo_up_manual_${customer.id}_${Date.now()}`,
                type: 'success' as const,
                message: `🔥 ${getComboTierLabel(comboTierAfter)}达成！当前连击 ${streakAfter}`,
                timestamp: Date.now(),
              },
            ]
          : state.notifications;
      const nextTotalCustomersServed = state.statistics.totalCustomersServed + 1;
      const nextTotalRevenue = state.statistics.totalRevenue + rewards.gold + rewards.tip;
      let nextTasks = applyTaskEvent(state.tasks, { type: 'serve_customers', amount: 1 });
      if (customer.type === 'vip') {
        nextTasks = applyTaskEvent(nextTasks, { type: 'serve_vip', amount: 1 });
      }
      nextTasks = applyTaskEvent(nextTasks, { type: 'earn_gold', amount: rewards.gold + rewards.tip });
      if (rewards.tip > 0) {
        nextTasks = applyTaskEvent(nextTasks, { type: 'earn_tips', amount: rewards.tip });
      }
      nextTasks = applyTaskEvent(nextTasks, { type: 'maintain_satisfaction', value: satisfaction });
      nextTasks = applyTaskEvent(nextTasks, { type: 'total_revenue', amount: nextTotalRevenue });
      nextTasks = applyTaskEvent(nextTasks, { type: 'total_customers', amount: nextTotalCustomersServed });
      
      const experiencedMaid = addExperience(maid, rewards.maidExperience);
      const updatedMaid = releaseMaid(experiencedMaid);
      const nextNotifications = [...notifications];
      if (experiencedMaid.level > maid.level) {
        nextNotifications.push({
          id: `maid_level_up_${maid.id}_${customer.id}_${Date.now()}`,
          type: 'success',
          message: `${maid.name} 升至 Lv.${experiencedMaid.level}，获得技能点`,
          timestamp: Date.now(),
        });
      }

      // 更新顾客状态
      const updatedCustomer = {
        ...completeService(settlement.customer),
        servingMaidId: undefined,
      };

      return {
        ...state,
        maids: state.maids.map(m => m.id === action.maidId ? updatedMaid : m),
        customers: state.customers.map(c => c.id === action.customerId ? updatedCustomer : c),
        runtime: {
          ...state.runtime,
          customersServedToday: (state.runtime.customersServedToday ?? 0) + 1,
          customerStreak: streakAfter,
          customerStatusTicks: {
            ...state.runtime.customerStatusTicks,
            [customer.id]: 2,
          },
        },
        tasks: nextTasks,
        notifications: nextNotifications.slice(-50),
        serviceReport: recordService(
          normalizeServiceReport(state.serviceReport, state.day),
          maid,
          satisfaction,
          rewards.tip,
          rewards.maidExperience
        ),
        finance: {
          ...state.finance,
          gold: state.finance.gold + rewards.gold + rewards.tip,
          dailyRevenue: state.finance.dailyRevenue + rewards.gold + rewards.tip,
        },
        reputation: normalizeReputation(state.reputation + rewards.reputation),
        statistics: {
          ...state.statistics,
          totalCustomersServed: nextTotalCustomersServed,
          totalRevenue: nextTotalRevenue,
          totalTipsEarned: state.statistics.totalTipsEarned + rewards.tip,
          perfectServicesCount: state.statistics.perfectServicesCount + (satisfaction >= 90 ? 1 : 0),
        },
      };
    }

    // ==================== 菜单管理 ====================
    case 'MANUAL_ASSIGN_SERVICE': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }

      const maid = state.maids.find((item) => item.id === action.maidId);
      const customer = state.customers.find((item) => item.id === action.customerId);
      if (!maid || !customer || !canAssignService(maid, customer, state.customers)) {
        return state;
      }

      const nextMaid = startService(maid, customer.id);
      const nextCustomer = startCustomerService(
        {
          ...customer,
          patience: clamp(customer.patience + 8, 0, 100),
          satisfaction: clamp(customer.satisfaction + 2, 0, 100),
        },
        maid.id
      );

      return {
        ...state,
        maids: state.maids.map((item) => (item.id === maid.id ? nextMaid : item)),
        customers: state.customers.map((item) => (item.id === customer.id ? nextCustomer : item)),
        notifications: [
          ...state.notifications,
          {
            id: `manual_assign_${maid.id}_${customer.id}_${Date.now()}`,
            type: 'success' as const,
            message: `🎯 ${maid.name} 已被手动派单给 ${customer.name}`,
            timestamp: Date.now(),
          },
        ].slice(-50),
      };
    }

    case 'SUPERVISE_SERVICE': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }

      const operationCooldowns = normalizeOperationCooldowns(state.runtime.operationCooldowns);
      const cost = COMMAND_COSTS.supervise_service;
      if (operationCooldowns.superviseServiceMs > 0 || state.finance.gold < cost) {
        return state;
      }

      const customer = state.customers.find((item) => item.id === action.customerId);
      if (!customer || customer.status !== 'waiting_order' || customer.serviceProgress === undefined) {
        return state;
      }

      const boostedProgress = clamp(customer.serviceProgress + 30, 0, 100);
      return {
        ...state,
        customers: state.customers.map((item) =>
          item.id === customer.id
            ? {
                ...item,
                serviceProgress: boostedProgress,
                patience: clamp(item.patience + 10, 0, 100),
                satisfaction: clamp(item.satisfaction + 3, 0, 100),
              }
            : item
        ),
        finance: {
          ...state.finance,
          gold: state.finance.gold - cost,
          dailyExpenses: state.finance.dailyExpenses + cost,
        },
        runtime: {
          ...state.runtime,
          operationCooldowns: {
            ...operationCooldowns,
            superviseServiceMs: COMMAND_COOLDOWN_MS.supervise_service,
          },
        },
        notifications: [
          ...state.notifications,
          {
            id: `supervise_service_${customer.id}_${Date.now()}`,
            type: 'success' as const,
            message: `🧭 督导完成，${customer.name} 的服务进度已推进`,
            timestamp: Date.now(),
          },
        ].slice(-50),
      };
    }

    case 'MOTIVATE_MAID': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }

      const operationCooldowns = normalizeOperationCooldowns(state.runtime.operationCooldowns);
      const cost = COMMAND_COSTS.motivate_maid;
      if (operationCooldowns.motivateMaidMs > 0 || state.finance.gold < cost) {
        return state;
      }

      const maid = state.maids.find((item) => item.id === action.maidId);
      if (!maid || maid.status.isResting) {
        return state;
      }

      const servingCustomerId = maid.status.servingCustomerId;
      return {
        ...state,
        maids: state.maids.map((item) =>
          item.id === maid.id
            ? {
                ...item,
                mood: clamp(item.mood + 16, 0, 100),
                stamina: clamp(item.stamina + 10, 0, 100),
                fatigue: clamp(item.fatigue + 4, 0, 100),
              }
            : item
        ),
        customers: state.customers.map((item) =>
          servingCustomerId && item.id === servingCustomerId && item.serviceProgress !== undefined
            ? {
                ...item,
                serviceProgress: clamp(item.serviceProgress + 15, 0, 100),
              }
            : item
        ),
        finance: {
          ...state.finance,
          gold: state.finance.gold - cost,
          dailyExpenses: state.finance.dailyExpenses + cost,
        },
        runtime: {
          ...state.runtime,
          operationCooldowns: {
            ...operationCooldowns,
            motivateMaidMs: COMMAND_COOLDOWN_MS.motivate_maid,
          },
        },
        notifications: [
          ...state.notifications,
          {
            id: `motivate_maid_${maid.id}_${Date.now()}`,
            type: 'success' as const,
            message: `📣 已鼓舞 ${maid.name}，状态提升`,
            timestamp: Date.now(),
          },
        ].slice(-50),
      };
    }

    case 'USE_CAFE_OPERATION': {
      if (!state.isBusinessHours || state.isPaused) {
        return state;
      }

      const operationCooldowns = normalizeOperationCooldowns(state.runtime.operationCooldowns);
      const cost = OPERATION_COSTS[action.operation];
      const now = Date.now();

      if (state.finance.gold < cost) {
        return {
          ...state,
          notifications: [
            ...state.notifications,
            {
              id: `op_gold_short_${action.operation}_${now}`,
              type: 'warning' as const,
              message: '金币不足，无法执行运营操作',
              timestamp: now,
            },
          ].slice(-50),
        };
      }

      if (
        (action.operation === 'attract_customers' && operationCooldowns.attractCustomersMs > 0) ||
        (action.operation === 'comfort_guests' && operationCooldowns.comfortGuestsMs > 0) ||
        (action.operation === 'service_rush' && operationCooldowns.serviceRushMs > 0)
      ) {
        return state;
      }

      if (action.operation === 'attract_customers') {
        const seatId = findNextAvailableSeatId(state.customers, state.facility.maxSeats);
        if (!seatId) {
          return {
            ...state,
            notifications: [
              ...state.notifications,
              {
                id: `op_no_seat_${now}`,
                type: 'info' as const,
                message: '座位已满，当前无法继续揽客',
                timestamp: now,
              },
            ].slice(-50),
          };
        }

        const newCustomer = generateCustomer(state.reputation, state.season);
        const order = generateOrder(newCustomer, state.menuItems, state.season);

        return {
          ...state,
          customers: [
            ...state.customers,
            {
              ...newCustomer,
              order,
              seatId,
              status: 'seated',
            },
          ],
          finance: {
            ...state.finance,
            gold: state.finance.gold - cost,
            dailyExpenses: state.finance.dailyExpenses + cost,
          },
          runtime: {
            ...state.runtime,
            operationCooldowns: {
              ...operationCooldowns,
              attractCustomersMs: OPERATION_COOLDOWN_MS.attract_customers,
            },
          },
          notifications: [
            ...state.notifications,
            {
              id: `op_attract_${newCustomer.id}`,
              type: 'success' as const,
              message: `📣 揽客成功，${newCustomer.name} 已入座（宣传费 -${cost}）`,
              timestamp: now,
            },
          ].slice(-50),
        };
      }

      if (action.operation === 'comfort_guests') {
        const targetCustomers = state.customers.filter(
          (customer) =>
            customer.status === 'seated' ||
            customer.status === 'ordering' ||
            customer.status === 'waiting_order' ||
            customer.status === 'waiting_seat'
        );
        if (targetCustomers.length === 0) {
          return {
            ...state,
            notifications: [
              ...state.notifications,
              {
                id: `op_no_guest_${now}`,
                type: 'info' as const,
                message: '当前没有可安抚的顾客',
                timestamp: now,
              },
            ].slice(-50),
          };
        }

        const targetIds = new Set(targetCustomers.map((customer) => customer.id));
        return {
          ...state,
          customers: state.customers.map((customer) => {
            if (!targetIds.has(customer.id)) {
              return customer;
            }

            const satisfactionBonus =
              customer.status === 'seated' || customer.status === 'waiting_order' ? 5 : 2;
            return {
              ...customer,
              patience: clamp(customer.patience + 24, 0, 100),
              satisfaction: clamp(customer.satisfaction + satisfactionBonus, 0, 100),
            };
          }),
          finance: {
            ...state.finance,
            gold: state.finance.gold - cost,
            dailyExpenses: state.finance.dailyExpenses + cost,
          },
          reputation: normalizeReputation(state.reputation),
          runtime: {
            ...state.runtime,
            operationCooldowns: {
              ...operationCooldowns,
              comfortGuestsMs: OPERATION_COOLDOWN_MS.comfort_guests,
            },
          },
          notifications: [
            ...state.notifications,
            {
              id: `op_comfort_${now}`,
              type: 'success' as const,
              message: `🍀 已安抚 ${targetCustomers.length} 位顾客，耐心回升（接待费 -${cost}）`,
              timestamp: now,
            },
          ].slice(-50),
        };
      }

      const workingMaids = state.maids.filter((maid) => !maid.status.isResting);
      if (workingMaids.length === 0) {
        return {
          ...state,
          notifications: [
            ...state.notifications,
            {
              id: `op_no_maid_${now}`,
              type: 'warning' as const,
              message: '没有在岗女仆，无法执行服务冲刺',
              timestamp: now,
            },
          ].slice(-50),
        };
      }

      const currentBoost = state.staffing.activeBoost;
      const nextBoost = currentBoost
        ? {
            ...currentBoost,
            source: `${currentBoost.source} + 服务冲刺`,
            remainingMinutes: Math.max(currentBoost.remainingMinutes, 20),
            serviceEfficiencyMultiplier: clamp(currentBoost.serviceEfficiencyMultiplier * 1.18, 0.7, 1.6),
            satisfactionBonus: clamp(currentBoost.satisfactionBonus - 4, -20, 20),
          }
        : {
            source: '服务冲刺',
            remainingMinutes: 20,
            spawnRateMultiplier: 1,
            serviceEfficiencyMultiplier: 1.22,
            satisfactionBonus: -4,
          };

      return {
        ...state,
        maids: state.maids.map((maid) =>
          maid.status.isResting
            ? maid
            : {
                ...maid,
                fatigue: clamp(maid.fatigue + 8, 0, 100),
                mood: clamp(maid.mood - 3, 0, 100),
              }
        ),
        staffing: {
          ...state.staffing,
          activeBoost: nextBoost,
        },
        finance: {
          ...state.finance,
          gold: state.finance.gold - cost,
          dailyExpenses: state.finance.dailyExpenses + cost,
        },
        runtime: {
          ...state.runtime,
          operationCooldowns: {
            ...operationCooldowns,
            serviceRushMs: OPERATION_COOLDOWN_MS.service_rush,
          },
        },
        notifications: [
          ...state.notifications,
          {
            id: `op_rush_${now}`,
            type: 'success' as const,
            message: `⚡ 服务冲刺启动，效率提升 20 分钟（代价：士气下降，运营费 -${cost}）`,
            timestamp: now,
          },
        ].slice(-50),
      };
    }

    case 'UNLOCK_MENU_ITEM': {
      const menuItem = state.menuItems.find(item => item.id === action.itemId);
      if (!menuItem || menuItem.unlocked) {
        return state;
      }

      // 检查金币是否足够
      if (state.finance.gold < menuItem.unlockCost) {
        return state;
      }

      return {
        ...state,
        menuItems: state.menuItems.map(item =>
          item.id === action.itemId
            ? { ...item, unlocked: true }
            : item
        ),
        tasks: applyTaskEvent(state.tasks, { type: 'unlock_menu_items', amount: 1 }),
        finance: {
          ...state.finance,
          gold: state.finance.gold - menuItem.unlockCost,
        },
      };
    }

    case 'SET_ITEM_PRICE': {
      const menuItem = state.menuItems.find(item => item.id === action.itemId);
      if (!menuItem || !menuItem.unlocked) {
        return state;
      }

      // 限制价格范围
      const minPrice = menuItem.basePrice * GAME_CONSTANTS.MIN_PRICE_MULTIPLIER;
      const maxPrice = menuItem.basePrice * GAME_CONSTANTS.MAX_PRICE_MULTIPLIER;
      const clampedPrice = Math.max(minPrice, Math.min(maxPrice, action.price));

      return {
        ...state,
        menuItems: state.menuItems.map(item =>
          item.id === action.itemId
            ? { ...item, currentPrice: clampedPrice }
            : item
        ),
      };
    }

    // ==================== 设施管理 ====================
    case 'UPGRADE_CAFE': {
      const { cafeLevel } = state.facility;
      if (cafeLevel >= GAME_CONSTANTS.MAX_CAFE_LEVEL) {
        return state;
      }

      const upgradeCost = getCafeUpgradeCost(cafeLevel);
      if (state.finance.gold < upgradeCost) {
        return state;
      }

      const newLevel = cafeLevel + 1;
      const newMaxSeats = GAME_CONSTANTS.BASE_SEATS + (newLevel - 1) * GAME_CONSTANTS.SEATS_PER_LEVEL;

      return {
        ...state,
        facility: {
          ...state.facility,
          cafeLevel: newLevel,
          maxSeats: newMaxSeats,
        },
        tasks: applyTaskEvent(state.tasks, { type: 'upgrade_cafe', level: newLevel }),
        finance: {
          ...state.finance,
          gold: state.finance.gold - upgradeCost,
        },
      };
    }

    case 'BUY_DECORATION': {
      const decoration = state.facility.decorations.find(d => d.id === action.decorationId);
      if (!decoration || decoration.purchased) {
        return state;
      }

      if (state.finance.gold < decoration.cost) {
        return state;
      }

      return {
        ...state,
        facility: {
          ...state.facility,
          decorations: state.facility.decorations.map(d =>
            d.id === action.decorationId
              ? { ...d, purchased: true }
              : d
          ),
        },
        finance: {
          ...state.finance,
          gold: state.finance.gold - decoration.cost,
        },
      };
    }

    case 'UPGRADE_EQUIPMENT': {
      const equipment = state.facility.equipment.find(e => e.id === action.equipmentId);
      if (!equipment || equipment.level >= equipment.maxLevel) {
        return state;
      }

      // 计算升级成本（随等级增加）
      const upgradeCost = getEquipmentUpgradeCost(equipment);
      if (state.finance.gold < upgradeCost) {
        return state;
      }

      return {
        ...state,
        facility: {
          ...state.facility,
          equipment: state.facility.equipment.map(e =>
            e.id === action.equipmentId
              ? { ...e, level: e.level + 1 }
              : e
          ),
        },
        finance: {
          ...state.finance,
          gold: state.finance.gold - upgradeCost,
        },
      };
    }

    case 'UNLOCK_AREA': {
      if (state.facility.unlockedAreas.includes(action.area)) {
        return state;
      }

      const unlockCost = getAreaUnlockCost(action.area);
      if (state.finance.gold < unlockCost) {
        return state;
      }

      return {
        ...state,
        facility: {
          ...state.facility,
          unlockedAreas: [...state.facility.unlockedAreas, action.area],
        },
        finance: {
          ...state.finance,
          gold: state.finance.gold - unlockCost,
        },
      };
    }

    // ==================== 财务 ====================
    case 'ADD_REVENUE': {
      if (action.amount <= 0) {
        return state;
      }

      return {
        ...state,
        finance: {
          ...state.finance,
          gold: state.finance.gold + action.amount,
          dailyRevenue: state.finance.dailyRevenue + action.amount,
        },
        statistics: {
          ...state.statistics,
          totalRevenue: state.statistics.totalRevenue + action.amount,
        },
      };
    }

    case 'ADD_EXPENSE': {
      if (action.amount <= 0) {
        return state;
      }

      return {
        ...state,
        finance: {
          ...state.finance,
          dailyExpenses: state.finance.dailyExpenses + action.amount,
        },
      };
    }

    case 'DEDUCT_GOLD': {
      if (action.amount <= 0) {
        return state;
      }

      return {
        ...state,
        finance: {
          ...state.finance,
          gold: Math.max(0, state.finance.gold - action.amount),
        },
      };
    }

    // ==================== 事件 ====================
    case 'TRIGGER_EVENT': {
      return {
        ...state,
        activeEvents: [...state.activeEvents, action.event],
        eventHistory: [...state.eventHistory, action.event],
      };
    }

    case 'END_EVENT': {
      return {
        ...state,
        activeEvents: state.activeEvents.filter(event => event.id !== action.eventId),
      };
    }

    case 'TRIGGER_OPERATION_INCIDENT': {
      return {
        ...state,
        activeIncident: action.incident,
        incidentHistory: [...state.incidentHistory, action.incident].slice(-20),
      };
    }

    case 'RESOLVE_OPERATION_INCIDENT': {
      if (!state.activeIncident) {
        return state;
      }

      const option = state.activeIncident.options.find((item) => item.id === action.optionId);
      if (!option) {
        return state;
      }

      const moodDelta = option.moodDelta ?? 0;
      const fatigueDelta = option.fatigueDelta ?? 0;
      const serviceEfficiencyMultiplier = option.serviceEfficiencyMultiplier ?? 1;
      const spawnRateMultiplier = option.spawnRateMultiplier ?? 1;
      const satisfactionBonus = option.satisfactionBonus ?? 0;
      const durationMinutes = option.durationMinutes ?? 0;

      const nextStaffing = {
        ...state.staffing,
        activeBoost:
          durationMinutes > 0
            ? {
                source: state.activeIncident.title,
                remainingMinutes: durationMinutes,
                serviceEfficiencyMultiplier: clamp(serviceEfficiencyMultiplier, 0.7, 1.6),
                spawnRateMultiplier: clamp(spawnRateMultiplier, 0.7, 1.6),
                satisfactionBonus: clamp(satisfactionBonus, -20, 20),
              }
            : null,
      };

      return {
        ...state,
        activeIncident: null,
        staffing: nextStaffing,
        reputation: normalizeReputation(state.reputation + (option.reputationDelta ?? 0)),
        finance: {
          ...state.finance,
          gold: Math.max(0, state.finance.gold + (option.goldDelta ?? 0)),
        },
        maids: state.maids.map((maid) => ({
          ...maid,
          mood: clamp(maid.mood + moodDelta, 0, 100),
          fatigue: clamp(maid.fatigue + fatigueDelta, 0, 100),
        })),
        notifications: [
          ...state.notifications,
          {
            id: `incident_resolved_${action.optionId}_${Date.now()}`,
            type: 'info',
            message: `已执行应对策略：${option.label}`,
            timestamp: Date.now(),
          },
        ],
      };
    }

    // ==================== 成就 ====================
    case 'UNLOCK_ACHIEVEMENT': {
      const achievement = state.achievements.find(a => a.id === action.achievementId);
      if (!achievement || achievement.unlocked) {
        return state;
      }

      return {
        ...state,
        achievements: state.achievements.map(a =>
          a.id === action.achievementId
            ? { ...a, unlocked: true, unlockedDate: Date.now() }
            : a
        ),
        finance: {
          ...state.finance,
          gold: state.finance.gold + achievement.reward,
        },
      };
    }

    case 'UPDATE_STATISTICS': {
      return {
        ...state,
        statistics: {
          ...state.statistics,
          ...action.updates,
        },
      };
    }

    // ==================== 任务 ====================
    case 'CLAIM_TASK_REWARD': {
      const { tasks, reward } = claimTaskReward(state.tasks, action.taskId);
      if (!reward) {
        return state;
      }

      return {
        ...state,
        tasks,
        finance: {
          ...state.finance,
          gold: state.finance.gold + reward.gold,
          dailyRevenue: state.finance.dailyRevenue + reward.gold,
        },
        reputation: normalizeReputation(state.reputation + reward.reputation),
        notifications: [
          ...state.notifications,
          {
            id: `task_reward_${action.taskId}_${Date.now()}`,
            type: 'success',
            message: `任务奖励已领取：+${reward.gold} 金币，声望 +${reward.reputation}`,
            timestamp: Date.now(),
          },
        ],
      };
    }

    // ==================== UI ====================
    case 'SET_ACTIVE_PANEL': {
      return {
        ...state,
        activePanel: action.panel,
      };
    }

    case 'OPEN_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      const zIndex = state.desktopUI.nextZIndex;

      return {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          activeWindowId: action.windowId,
          nextZIndex: zIndex + 1,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              open: true,
              minimized: false,
              zIndex,
            },
          },
        },
      };
    }

    case 'CLOSE_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open) {
        return state;
      }

      const nextState: GameState = {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              open: false,
              minimized: false,
            },
          },
        },
      };

      return {
        ...nextState,
        desktopUI: {
          ...nextState.desktopUI,
          activeWindowId:
            state.desktopUI.activeWindowId === action.windowId
              ? getTopFocusableWindowId(nextState)
              : state.desktopUI.activeWindowId,
        },
      };
    }

    case 'FOCUS_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open || windowState.minimized) {
        return state;
      }

      const zIndex = state.desktopUI.nextZIndex;
      return {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          activeWindowId: action.windowId,
          nextZIndex: zIndex + 1,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              zIndex,
            },
          },
        },
      };
    }

    case 'MOVE_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open) {
        return state;
      }

      const nextX = Number.isFinite(action.x) ? action.x : windowState.x;
      const nextY = Number.isFinite(action.y) ? action.y : windowState.y;
      if (nextX === windowState.x && nextY === windowState.y) {
        return state;
      }

      return {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              x: nextX,
              y: nextY,
            },
          },
        },
      };
    }

    case 'RESIZE_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open) {
        return state;
      }

      const nextWidth = Number.isFinite(action.width) ? action.width : windowState.width;
      const nextHeight = Number.isFinite(action.height) ? action.height : windowState.height;
      if (nextWidth === windowState.width && nextHeight === windowState.height) {
        return state;
      }

      return {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              width: nextWidth,
              height: nextHeight,
            },
          },
        },
      };
    }

    case 'MINIMIZE_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open || windowState.minimized) {
        return state;
      }

      const nextState: GameState = {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              minimized: true,
            },
          },
        },
      };

      return {
        ...nextState,
        desktopUI: {
          ...nextState.desktopUI,
          activeWindowId:
            state.desktopUI.activeWindowId === action.windowId
              ? getTopFocusableWindowId(nextState)
              : state.desktopUI.activeWindowId,
        },
      };
    }

    case 'RESTORE_FLOATING_WINDOW': {
      const windowState = state.desktopUI.floatingWindows[action.windowId];
      if (!windowState.open || !windowState.minimized) {
        return state;
      }

      const zIndex = state.desktopUI.nextZIndex;
      return {
        ...state,
        desktopUI: {
          ...state.desktopUI,
          activeWindowId: action.windowId,
          nextZIndex: zIndex + 1,
          floatingWindows: {
            ...state.desktopUI.floatingWindows,
            [action.windowId]: {
              ...windowState,
              minimized: false,
              zIndex,
            },
          },
        },
      };
    }

    case 'SELECT_MAID': {
      return {
        ...state,
        selectedMaidId: action.maidId,
      };
    }

    case 'SELECT_CUSTOMER': {
      return {
        ...state,
        selectedCustomerId: action.customerId,
      };
    }

    case 'CLOSE_DAILY_SUMMARY': {
      if (!state.isBusinessHours) {
        return {
          ...state,
          dailySummaryOpen: true,
        };
      }

      return {
        ...state,
        dailySummaryOpen: false,
      };
    }

    case 'APPLY_NATIVE_STAFFING_PATCH': {
      if (action.sourceState && action.sourceState !== state) {
        return state;
      }
      const nativeMaidsById = new Map(action.patch.maids.map((maid) => [maid.id, maid] as const));
      const maids = state.maids.map((maid) => {
        const nativeMaid = nativeMaidsById.get(maid.id);
        if (!nativeMaid) {
          return maid;
        }
        return normalizeMaidState({
          ...maid,
          ...nativeMaid,
          experience: maid.experience,
          level: maid.level,
          stats: maid.stats,
          skills: maid.skills,
          skillPoints: maid.skillPoints,
          lastTrainingDay: maid.lastTrainingDay,
        });
      });
      const serviceBindings = normalizeServiceBindings(maids, state.customers);

      return {
        ...state,
        ...serviceBindings,
        staffing: normalizeStaffingState(action.patch.staffing),
        activeIncident: action.patch.activeIncident,
        incidentHistory: action.patch.incidentHistory.slice(-20),
        notifications: [...state.notifications, ...action.patch.notifications].slice(-50),
        runtime: {
          ...state.runtime,
          nativeStaffingPrimed: true,
          nativeStaffingFrame: action.patch.frame,
        },
      };
    }

    case 'ADD_NOTIFICATION': {
      const maxNotifications = 50;
      return {
        ...state,
        notifications: [...state.notifications, action.notification].slice(-maxNotifications),
      };
    }

    case 'REMOVE_NOTIFICATION': {
      return {
        ...state,
        notifications: state.notifications.filter(n => n.id !== action.notificationId),
      };
    }

    // ==================== 存储 ====================
    case 'LOAD_GAME': {
      const shouldRestoreDailySummary = action.state.isBusinessHours === false;
      const maids = Array.isArray(action.state.maids)
        ? action.state.maids.map((maid) => normalizeMaidState(maid))
        : initialGameState.maids;
      const customers = Array.isArray(action.state.customers) ? action.state.customers : [];
      const serviceBindings = normalizeServiceBindings(maids, customers);

      return {
        ...action.state,
        ...serviceBindings,
        time: shouldRestoreDailySummary
          ? GAME_CONSTANTS.BUSINESS_END_TIME
          : action.state.time,
        isPaused: shouldRestoreDailySummary
          ? true
          : action.state.isPaused,
        runtime: action.state.runtime
          ? {
              customerSpawnMs: sanitizeNonNegativeNumber(action.state.runtime.customerSpawnMs),
              customerStatusTicks: action.state.runtime.customerStatusTicks ?? {},
              customersServedToday: action.state.runtime.customersServedToday ?? 0,
              customerStreak: action.state.runtime.customerStreak ?? 0,
              operationCooldowns: normalizeOperationCooldowns(action.state.runtime.operationCooldowns),
              nativeStaffingPrimed: false,
              nativeStaffingFrame: null,
            }
          : {
              customerSpawnMs: 0,
              customerStatusTicks: {},
              customersServedToday: 0,
              customerStreak: 0,
              operationCooldowns: { ...DEFAULT_OPERATION_COOLDOWNS },
              nativeStaffingPrimed: false,
              nativeStaffingFrame: null,
            },
        serviceReport: normalizeServiceReport(action.state.serviceReport, action.state.day),
        staffing: normalizeStaffingState(action.state.staffing ?? initialGameState.staffing),
        activeIncident: action.state.activeIncident ?? null,
        incidentHistory: Array.isArray(action.state.incidentHistory)
          ? action.state.incidentHistory.slice(-20)
          : [],
        tasks: Array.isArray(action.state.tasks)
          ? removeDailyTasks(action.state.tasks)
          : initialGameState.tasks,
        notifications: Array.isArray(action.state.notifications) ? action.state.notifications : [],
        selectedMaidId: action.state.selectedMaidId ?? null,
        selectedCustomerId: action.state.selectedCustomerId ?? null,
        reputation: normalizeReputation(action.state.reputation ?? initialGameState.reputation),
        activePanel: action.state.activePanel ?? 'cafe',
        activeEvents: action.state.activeEvents ?? [],
        eventHistory: action.state.eventHistory ?? [],
        desktopUI: action.state.desktopUI ?? initialGameState.desktopUI,
        dailySummaryOpen: shouldRestoreDailySummary,
      };
    }

    case 'RESET_GAME': {
      return initialGameState;
    }

    default:
      return state;
  }
}

export default gameReducer;

