import { env } from '../config/env.js';
import { createKafkaClient, publishEventsToKafka } from '../kafka/client.js';
import { generateSimulationEvents } from '../services/eventIngestionService.js';

function parseArgs(argv) {
  const options = {
    count: 8,
    delayMs: 400,
    mode: 'kafka',
    apiUrl: `http://localhost:${env.port}`,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.mode = 'dry-run';
    } else if (arg === '--http') {
      options.mode = 'http';
    } else if (arg === '--count' && argv[i + 1]) {
      options.count = Number.parseInt(argv[i + 1], 10);
      i += 1;
    } else if (arg === '--delay' && argv[i + 1]) {
      options.delayMs = Number.parseInt(argv[i + 1], 10);
      i += 1;
    } else if (arg === '--url' && argv[i + 1]) {
      options.apiUrl = argv[i + 1].replace(/\/+$/, '');
      i += 1;
    }
  }

  return options;
}

async function runHttpMode(events, { apiUrl, delayMs }) {
  const credentials = Buffer.from(`${env.basicAuthUser}:${env.basicAuthPass}`).toString('base64');
  console.log(`[simulator] Sending ${events.length} events via HTTP to ${apiUrl}/api/events...`);

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const response = await fetch(`${apiUrl}/api/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${credentials}`,
      },
      body: JSON.stringify(event),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${body.error || response.statusText}`);
    }

    console.log(
      `[${i + 1}/${events.length}] HTTP ${event.event_type.toUpperCase()} ${event.product_id} qty=${event.quantity}${
        event.unit_price !== undefined ? ` @$${event.unit_price}` : ''
      } -> OK`
    );

    if (delayMs > 0 && i < events.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const events = generateSimulationEvents({ count: options.count });

  if (options.mode === 'dry-run') {
    console.log(`[simulator] Dry-run mode (${events.length} events generated):`);
    console.log(JSON.stringify(events, null, 2));
    return;
  }

  if (options.mode === 'http') {
    await runHttpMode(events, options);
    console.log('[simulator] Completed HTTP simulation.');
    return;
  }

  const brokers = env.kafkaBrokers.length > 0 ? env.kafkaBrokers : ['localhost:9092'];
  console.log(
    `[simulator] Publishing ${events.length} events to Kafka topic "${env.kafkaTopic}" on [${brokers.join(', ')}]...`
  );

  const producer = createKafkaClient({ brokers }).producer({ idempotent: true, maxInFlightRequests: 1 });
  await producer.connect();
  try {
    await publishEventsToKafka(events, {
      topic: env.kafkaTopic,
      delayMs: options.delayMs,
      producer,
      onPublish: (event, idx, total) => {
        console.log(
          `[${idx + 1}/${total}] Published ${event.event_type.toUpperCase()} ${event.product_id} qty=${event.quantity}${
            event.unit_price !== undefined ? ` @$${event.unit_price}` : ''
          } (event_id=${event.event_id})`
        );
      },
    });
  } finally {
    await producer.disconnect();
  }

  console.log('[simulator] All Kafka events published successfully.');
}

main().catch((error) => {
  console.error('[simulator] Failed:', error.message);
  process.exitCode = 1;
});

