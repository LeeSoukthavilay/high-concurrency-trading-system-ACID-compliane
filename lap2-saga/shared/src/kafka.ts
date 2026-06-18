import { Kafka, type Producer, type Consumer } from "kafkajs";
import { KAFKA_BROKER } from "./types";

const kafka = new Kafka({
  clientId: "lap2-saga",
  brokers: [KAFKA_BROKER],
  retry: {
    initialRetryTime: 100,
    retries: 5,
  },
});

let _producer: Producer | null = null;

export async function getProducer(): Promise<Producer> {
  if (!_producer) {
    _producer = kafka.producer({ allowAutoTopicCreation: true });
    await _producer.connect();
  }
  return _producer;
}

export function createConsumer(groupId: string): Consumer {
  return kafka.consumer({ groupId, allowAutoTopicCreation: true });
}

export { kafka };
