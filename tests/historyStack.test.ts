import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_PARAMS, cloneInteractionMatrix, cloneParticleTypes } from '../src/types/sim';
import { WorkbenchHistoryStack } from '../src/ui/historyStack';

function makeParams(gravity: number) {
  return {
    ...DEFAULT_SIM_PARAMS,
    gravity,
    particleTypes: cloneParticleTypes(DEFAULT_SIM_PARAMS.particleTypes),
    interactionMatrix: cloneInteractionMatrix(DEFAULT_SIM_PARAMS.interactionMatrix),
  };
}

describe('WorkbenchHistoryStack', () => {
  it('supports push, undo, redo, and truncates redo branch on new edit', () => {
    const stack = new WorkbenchHistoryStack({
      params: makeParams(DEFAULT_SIM_PARAMS.gravity),
      spawnPoints: [],
      zones: [],
    });

    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);

    stack.push({ params: makeParams(9.81), spawnPoints: [], zones: [] }, 0);
    stack.push({ params: makeParams(5.0), spawnPoints: [], zones: [] }, 0);

    expect(stack.canUndo()).toBe(true);
    const u1 = stack.undo();
    expect(u1?.params.gravity).toBeCloseTo(9.81);
    expect(stack.canRedo()).toBe(true);

    const u2 = stack.undo();
    expect(u2?.params.gravity).toBeCloseTo(DEFAULT_SIM_PARAMS.gravity);
    expect(stack.canUndo()).toBe(false);

    const r1 = stack.redo();
    expect(r1?.params.gravity).toBeCloseTo(9.81);

    // Pushing a new change after undo clears redo branch
    stack.push({ params: makeParams(11.0), spawnPoints: [], zones: [] }, 0);
    expect(stack.canRedo()).toBe(false);
    expect(stack.undo()?.params.gravity).toBeCloseTo(9.81);
  });
});
