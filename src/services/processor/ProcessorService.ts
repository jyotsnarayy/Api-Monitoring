import type { Failure } from "../../shared/types.js";
import AppError from "../../shared/utils/AppError.js";
import eventEnvelopeSchema from "./eventEnvelopeSchema.js";
import eventRepository from "./repository/EventRepository.js";

class ProcessorService {
  repository: typeof eventRepository;

  constructor(repository = eventRepository) {
    this.repository = repository;
  }

  async process(content: Buffer) {
    let event;
    try {
      if (content.length > 128 * 1024) throw new Error("Oversized envelope");
      event = eventEnvelopeSchema.parse(JSON.parse(content.toString("utf8")));
    } catch {
      throw new AppError("Invalid event envelope", 400);
    }
    try {
      return await this.repository.persist(event);
    } catch (caught) {
      const error = caught as Failure;
      error.eventContext = { eventId: event.eventId, tenantId: event.tenantId, projectId: event.projectId };
      throw error;
    }
  }
}

export { ProcessorService };
export default new ProcessorService();
