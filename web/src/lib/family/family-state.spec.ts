import { FamilyState } from '#lib/family/family-state.svelte.ts';
import { FamilyRole } from '@immich/sdk';

const mocks = vi.hoisted(() => ({ getMyFamily: vi.fn() }));
vi.mock('@immich/sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMyFamily: mocks.getMyFamily,
  // the SDK's own test is "an HttpError"; here anything carrying a status stands in for one
  isHttpError: (error: unknown) => typeof (error as { status?: unknown } | null)?.status === 'number',
}));

describe('FamilyState', () => {
  beforeEach(() => mocks.getMyFamily.mockReset());

  it('asks again after a failed request instead of caching the failure', async () => {
    const state = new FamilyState();
    mocks.getMyFamily.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ role: FamilyRole.Member });

    await state.load();
    expect(state.inFamily).toBe(false);
    await state.load();
    expect(state.inFamily).toBe(true);
    expect(state.role).toBe(FamilyRole.Member);
    expect(mocks.getMyFamily).toHaveBeenCalledTimes(2);
  });

  it('loads once while it is known, and shares a request in flight', async () => {
    const state = new FamilyState();
    mocks.getMyFamily.mockResolvedValue({ role: FamilyRole.Admin });
    await Promise.all([state.load(), state.load()]);
    await state.load();
    expect(mocks.getMyFamily).toHaveBeenCalledTimes(1);
  });

  it('invalidate drops a stale role, and a request in flight cannot bring it back', async () => {
    const state = new FamilyState();
    let resolve!: (value: { role: FamilyRole }) => void;
    mocks.getMyFamily.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const loading = state.load();
    state.invalidate();
    // whoever was waiting gets the membership as it is now, never the dropped answer and never "no family"
    mocks.getMyFamily.mockResolvedValueOnce({ role: FamilyRole.Viewer });
    resolve({ role: FamilyRole.Admin });
    await loading;
    expect(state.role).toBe(FamilyRole.Viewer);
    expect(state.inFamily).toBe(true);

    mocks.getMyFamily.mockResolvedValue({ role: FamilyRole.Viewer });
    await state.refresh();
    expect(state.role).toBe(FamilyRole.Viewer);
    mocks.getMyFamily.mockResolvedValue({ role: FamilyRole.Member });
    await state.refresh();
    expect(state.role).toBe(FamilyRole.Member);
  });

  it('a second caller sharing a request in flight also gets the answer as it is now (the /people race)', async () => {
    const state = new FamilyState();
    let resolve!: (value: { role: FamilyRole }) => void;
    mocks.getMyFamily.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const first = state.load();
    const second = state.load();
    state.invalidate();
    mocks.getMyFamily.mockResolvedValueOnce({ role: FamilyRole.Member });
    resolve({ role: FamilyRole.Admin });
    await second;
    expect(state.inFamily).toBe(true);
    expect(state.role).toBe(FamilyRole.Member);
    await first;
    expect(mocks.getMyFamily).toHaveBeenCalledTimes(2);
  });

  it('tells "in no family" (the server said so) from a question that failed', async () => {
    const state = new FamilyState();
    mocks.getMyFamily.mockRejectedValueOnce(new Error('offline'));
    await state.load();
    expect(state.inFamily).toBe(false);
    expect(state.noFamily).toBe(false);

    mocks.getMyFamily.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
    await state.load();
    expect(state.noFamily).toBe(true);

    mocks.getMyFamily.mockResolvedValueOnce({ role: FamilyRole.Admin });
    await state.load();
    expect(state.inFamily).toBe(true);
    expect(state.noFamily).toBe(false);
  });
});
