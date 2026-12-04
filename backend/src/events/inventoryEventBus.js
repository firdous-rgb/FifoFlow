import { EventEmitter } from 'node:events';

/**
 * In-process pub/sub for "inventory changed" notifications, fanned out to SSE clients.
 * Emitted only after the corresponding database transaction has committed.
 */
export function createInventoryEventBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);

  return {
    publish({ type, productId = null }) {
      emitter.emit('inventory', {
        type,
        product_id: productId ?? null,
        at: new Date().toISOString(),
      });
    },
    subscribe(listener) {
      emitter.on('inventory', listener);
      return () => emitter.off('inventory', listener);
    },
    listenerCount() {
      return emitter.listenerCount('inventory');
    },
  };
}

export const inventoryEventBus = createInventoryEventBus();
