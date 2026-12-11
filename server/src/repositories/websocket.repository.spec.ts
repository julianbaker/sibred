import { WebsocketRepository } from 'src/repositories/websocket.repository.js';

const newRepository = () => {
  const events = { emit: vi.fn().mockResolvedValue(void 0) };
  const logger = { setContext: vi.fn(), log: vi.fn(), error: vi.fn() };
  const repository = new WebsocketRepository(events as never, logger as never);
  const client = { id: 'c1', join: vi.fn().mockResolvedValue(void 0), emit: vi.fn(), disconnect: vi.fn() };
  const auth = { user: { id: 'u1' }, session: { id: 's1' } };
  return { repository, client, events, auth };
};

// family fork: authentication and joining the rooms are not atomic, so a connection asks again after it has joined
describe(WebsocketRepository.name, () => {
  it('joins the rooms and announces the connection when the second check passes too', async () => {
    const { repository, client, events, auth } = newRepository();
    const authFn = vi.fn().mockResolvedValue(auth);
    repository.setAuthFn(authFn);

    await repository.handleConnection(client as never);

    expect(authFn).toHaveBeenCalledTimes(2);
    expect(client.join).toHaveBeenCalledWith('u1');
    expect(client.join).toHaveBeenCalledWith('s1');
    expect(events.emit).toHaveBeenCalledWith('WebsocketConnect', { userId: 'u1' });
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('drops a connection whose member was removed between authenticating and joining', async () => {
    const { repository, client, events, auth } = newRepository();
    const authFn = vi.fn().mockResolvedValueOnce(auth).mockRejectedValueOnce(new Error('Invalid user token'));
    repository.setAuthFn(authFn);

    await repository.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('error', 'unauthorized');
    expect(client.disconnect).toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });
});
