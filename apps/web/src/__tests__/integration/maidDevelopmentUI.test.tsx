import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MaidPanel } from '@/components/panels/MaidPanel';
import { DailySummaryModal } from '@/components/modals/DailySummaryModal';
import { initialGameState } from '@/data/initialState';
import { generateRandomMaid } from '@/systems/maidSystem';
import { MAID_SKILL_DETAILS } from '@/systems/maidDevelopmentSystem';
import { GameState } from '@/types';

let gameState: GameState;
const dispatch = vi.fn();

vi.mock('@/components/game/GameProvider', () => ({
  useGame: () => ({ state: gameState, dispatch }),
}));

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  gameState = {
    ...initialGameState,
    maids: [{ ...generateRandomMaid(), id: 'maid-ui', name: '小雪', skillPoints: 1 }],
  };
});

afterEach(cleanup);

describe('Maid development player controls', () => {
  it('opens development from the maid card and dispatches the selected choices', () => {
    render(<MaidPanel />);
    fireEvent.click(screen.getByRole('button', { name: '查看小雪的详情与专长培养' }));
    expect(screen.getByRole('heading', { name: '专长培养' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', {
      name: `为${MAID_SKILL_DETAILS.service.label}分配技能点`,
    }));
    expect(dispatch).toHaveBeenCalledWith({
      type: 'ALLOCATE_MAID_SKILL_POINT', maidId: 'maid-ui', skill: 'service',
    });
    const training = screen.getByRole('button', {
      name: `研修${MAID_SKILL_DETAILS.guestCare.label}，消耗120金币`,
    });
    expect(training).toBeEnabled();
    fireEvent.click(training);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'TRAIN_MAID_SKILL', maidId: 'maid-ui', skill: 'guestCare',
    });
  });

  it('disables unavailable training with a visible reason', () => {
    gameState = {
      ...gameState,
      maids: [{ ...gameState.maids[0], lastTrainingDay: gameState.day, skillPoints: 0 }],
    };
    render(<MaidPanel />);
    fireEvent.click(screen.getByRole('button', { name: '查看小雪的详情与专长培养' }));
    expect(screen.getByRole('button', {
      name: `研修${MAID_SKILL_DETAILS.service.label}，消耗120金币`,
    })).toBeDisabled();
    expect(screen.getByRole('button', {
      name: `为${MAID_SKILL_DETAILS.service.label}分配技能点`,
    })).toBeDisabled();
    expect(screen.getAllByText(/今日.*研修|今天.*研修|已.*研修/).length).toBeGreaterThan(0);
  });

  it('shows actual daily outcomes and keeps the next-day control available', () => {
    const nextDay = vi.fn();
    render(<DailySummaryModal
      isOpen
      onClose={vi.fn()}
      onStartNewDay={nextDay}
      day={1}
      finance={gameState.finance}
      maids={gameState.maids}
      facility={gameState.facility}
      customersServedToday={2}
      statistics={gameState.statistics}
      serviceReport={{
        day: 1, servedCount: 2, lostCount: 1, satisfactionTotal: 170,
        tipsEarned: 25, experienceEarned: 44,
        byMaid: {
          'maid-ui': { name: '小雪', servedCount: 2, satisfactionTotal: 170, tipsEarned: 25, experienceEarned: 44 },
        },
      }}
    />);
    expect(screen.getByRole('heading', { name: '今日接待复盘' })).toBeInTheDocument();
    expect(screen.getByText(/平均满意度 85/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: '女仆接待表现' })).toHaveTextContent('小雪');
    fireEvent.click(screen.getByRole('button', { name: /开始新的一天/ }));
    expect(nextDay).toHaveBeenCalledTimes(1);
  });
});
