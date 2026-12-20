import { FamilyState } from '#lib/family/family-state.svelte.ts';
import { FamilyRole } from '@immich/sdk';

// Only the question the state asks is replaced. The SDK itself stays real, so an answer from the server turns into
// the same `HttpError` it throws in the app (see `answerWith`).
const mocks = vi.hoisted(() => ({ getMyFamily: vi.fn(), sdk: undefined as unknown as typeof import('@immich/sdk') }));
vi.mock('@immich/sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@immich/sdk')>();
  mocks.sdk = sdk;
  return { ...sdk, getMyFamily: mocks.getMyFamily };
});

/** Makes the next question run through the real SDK, with the server answering this status. */
const answerWith = (status: number, statusText: string) => {
  mocks.sdk.defaults.fetch = () => Promise.resolve(Response.json({ message: statusText }, { status, statusText }));
  mocks.getMyFamily.mockImplementationOnce(() => mocks.sdk.getMyFamily());
};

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

    answerWith(500, 'Internal Server Error');
    await state.load();
    expect(state.inFamily).toBe(false);
    expect(state.noFamily).toBe(false);

    answerWith(404, 'Not Found');
    await state.load();
    expect(state.noFamily).toBe(true);

    mocks.getMyFamily.mockResolvedValueOnce({ role: FamilyRole.Admin });
    await state.load();
    expect(state.inFamily).toBe(true);
    expect(state.noFamily).toBe(false);
  });
});
