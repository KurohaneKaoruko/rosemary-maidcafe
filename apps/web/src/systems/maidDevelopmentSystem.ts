import { GameState, Maid, MaidSkillKey } from '@/types';

export const MAID_SKILL_KEYS: MaidSkillKey[] = ['service', 'guestCare', 'emergency'];

export const MAID_SKILL_DETAILS: Record<MaidSkillKey, { label: string; description: string }> = {
  service: {
    label: '服务技巧',
    description: '每级服务进度加成 +6%。',
  },
  guestCare: {
    label: '待客之道',
    description: '每级顾客满意度 +2。',
  },
  emergency: {
    label: '应变能力',
    description: '高峰期或至少 3 位待接待顾客时，每级服务进度加成 +9%；平时每级 +1%。',
  },
};

export const TRAINING_STAMINA_COST = 20;
export const TRAINING_FATIGUE_COST = 8;
export const TRAINING_EXPERIENCE = 40;

export function getTrainingCost(maid: Maid, skill: MaidSkillKey): number {
  return 120 + maid.skills[skill] * 40;
}

export function getTrainingBlockedReason(
  state: GameState,
  maid: Maid,
  skill: MaidSkillKey
): string | null {
  if (!state.isBusinessHours) {
    return '营业结束后不能安排研修';
  }
  if (!MAID_SKILL_KEYS.includes(skill)) {
    return '研修技能无效';
  }
  if (!state.maids.some((candidate) => candidate.id === maid.id)) {
    return '找不到这名女仆';
  }
  if (maid.status.isWorking || maid.status.servingCustomerId !== null) {
    return '女仆正在接待，暂时不能研修';
  }
  if (state.customers.some((customer) => customer.status === 'waiting_order' && customer.servingMaidId === maid.id)) {
    return '女仆仍绑定着顾客，暂时不能研修';
  }
  if (!Number.isFinite(maid.stamina) || maid.stamina < TRAINING_STAMINA_COST * 2) {
    return '体力不足，需要至少 40 点体力';
  }
  if (!Number.isFinite(maid.fatigue) || maid.fatigue > 70) {
    return '疲劳过高，需要先休息';
  }
  if ((maid.lastTrainingDay ?? 0) >= state.day) {
    return '这名女仆今天已经完成研修';
  }
  if (!Number.isInteger(maid.skills[skill]) || maid.skills[skill] < 0) {
    return '该专长等级无效';
  }
  if (maid.skills[skill] >= 10) {
    return '该专长已达到最高等级';
  }
  if (state.finance.gold < getTrainingCost(maid, skill)) {
    return `金币不足，研修需要 ${getTrainingCost(maid, skill)} 金币`;
  }

  return null;
}
