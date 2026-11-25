import { Customer, Maid, StaffingState } from '@/types';
import { applyServiceComboToRewards } from '@/systems/comboSystem';
import { calculateRewards, calculateSatisfaction } from '@/systems/customerSystem';
import { getMaidSatisfactionBonus } from '@/systems/staffingSystem';

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function calculateServiceSettlement(
  maid: Maid,
  customer: Customer,
  waitTime: number,
  staffing: StaffingState,
  streak: number
) {
  const satisfaction = clamp(
    calculateSatisfaction(maid, customer, waitTime) + getMaidSatisfactionBonus(maid, staffing),
    0,
    100
  );
  const satisfiedCustomer = { ...customer, satisfaction };
  const rewards = applyServiceComboToRewards(calculateRewards(satisfiedCustomer, maid), streak);

  return {
    customer: satisfiedCustomer,
    satisfaction,
    rewards,
  };
}
