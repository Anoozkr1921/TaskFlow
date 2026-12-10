# TaskFlow — System Architecture

> **Project:** Distributed Background Job Processing & Management Platform  
> **Architecture Style:** Modular Monolith + Independent Background Processes  
> **Primary Focus:** Reliability, Scalability, Fault Tolerance, and Distributed Systems  
> **Status:** Architecture Defined — Implementation in Progress

---

# 1. Architectural Overview

TaskFlow is a distributed background job processing platform designed to accept, schedule, execute, monitor, and manage asynchronous tasks.

The system separates job submission from job execution.

Instead of executing time-consuming operations inside an HTTP request-response cycle, TaskFlow persists job requests and processes them asynchronously using independent worker processes.

The architecture consists of the following major components:

1. API Layer
2. Authentication and Authorization Layer
3. Persistence Layer
4. Queue Infrastructure
5. Outbox Dispatcher
6. Worker Layer
7. Observability Layer
8. Frontend Dashboard

## 1.1 High-Level Architecture

```mermaid
flowchart TB
    USER["Users / API Clients"]
    FRONTEND["React Dashboard"]
    LB["Load Balancer"]

    USER --> LB
    FRONTEND --> LB

    subgraph API["API Layer — Express + TypeScript"]
        API1["API Instance 1"]
        API2["API Instance 2"]
        AUTH["Authentication"]
        VALIDATION["Validation and Rate Limiting"]
        CONTROLLER["Controllers"]
        SERVICE["Business Services"]
        REPOSITORY["Repositories"]

        API1 --> AUTH
        API2 --> AUTH
        AUTH --> VALIDATION
        VALIDATION --> CONTROLLER
        CONTROLLER --> SERVICE
        SERVICE --> REPOSITORY
    end

    LB --> API1
    LB --> API2

    subgraph DATABASE["Persistence Layer"]
        PG[("Neon PostgreSQL")]
        OUTBOX["Transactional Outbox"]
    end

    REPOSITORY --> PG
    SERVICE --> OUTBOX

    subgraph QUEUE["Queue Infrastructure"]
        DISPATCHER["Outbox Dispatcher"]
        REDIS[("Redis")]
        BULLMQ["BullMQ Queues"]
        DLQ["Dead Letter Queue"]
    end

    OUTBOX --> DISPATCHER
    DISPATCHER --> REDIS
    REDIS --> BULLMQ
    BULLMQ --> DLQ

    subgraph WORKERS["Independent Worker Processes"]
        W1["Worker Process 1"]
        W2["Worker Process 2"]
        WN["Worker Process N"]
        REGISTRY["Processor Registry"]

        W1 --> REGISTRY
        W2 --> REGISTRY
        WN --> REGISTRY
    end

    BULLMQ --> W1
    BULLMQ --> W2
    BULLMQ --> WN

    REGISTRY --> HANDLERS["Job Handlers"]
    WORKERS --> PG

    subgraph OBSERVABILITY["Observability"]
        LOGS["Pino Structured Logs"]
        METRICS["Prometheus Metrics"]
        GRAFANA["Grafana Dashboards"]
    end

    API --> LOGS
    WORKERS --> LOGS
    API --> METRICS
    WORKERS --> METRICS
    METRICS --> GRAFANA
```

---

# 2. Architectural Principles

TaskFlow follows these engineering principles.

## 2.1 Separation of Concerns

Every component has a clearly defined responsibility.

For example:

- Controllers handle HTTP requests and responses.
- Services contain business logic.
- Repositories interact with PostgreSQL.
- Workers execute background jobs.
- Dispatchers publish pending outbox events.
- Middleware handles cross-cutting concerns.

## 2.2 Database as the Source of Truth

PostgreSQL is the durable source of truth for application data.

Redis is used for queue coordination and temporary queue state.

Important business information must not exist exclusively in Redis.

## 2.3 Independent Scalability

API instances, dispatchers, and workers should run independently.

This allows the system to scale worker capacity without scaling API capacity unnecessarily.

## 2.4 Reliability Over Convenience

The system must account for:

- Worker crashes.
- Redis outages.
- Database connection failures.
- Duplicate message delivery.
- Network interruptions.
- Job execution timeouts.
- Partial failures.

## 2.5 At-Least-Once Delivery

TaskFlow is designed around at-least-once job delivery.

A job may be delivered or executed more than once under certain failure conditions.

Therefore, job handlers must be designed to be idempotent.

Exactly-once execution is not assumed.

---

# 3. Technology Stack

| Component | Technology |
|---|---|
| Language | TypeScript |
| Runtime | Node.js |
| API Framework | Express 5 |
| Database | PostgreSQL |
| Database Hosting | Neon |
| ORM | Prisma 7 |
| Database Adapter | Prisma Neon Adapter |
| Queue | BullMQ |
| Queue Storage | Redis |
| Redis Client | ioredis |
| Authentication | JWT |
| Validation | Zod |
| Password Hashing | bcrypt |
| Logging | Pino |
| Testing | Jest and Supertest |
| Frontend | React and TypeScript |
| Metrics | Prometheus |
| Monitoring | Grafana |
| Containerization | Docker |
| Load Testing | k6 |

---

# 4. Component Responsibilities

## 4.1 API Layer

The API layer is responsible for accepting client requests.

Responsibilities:

- User registration and authentication.
- Job submission.
- Job retrieval.
- Job cancellation.
- Job retry requests.
- Job status retrieval.
- Request validation.
- Authorization.
- Rate limiting.

The API layer must not execute long-running jobs directly.

## 4.2 Authentication Layer

Responsibilities:

- Verify user credentials.
- Hash passwords before storing them.
- Generate JWT access tokens.
- Verify incoming tokens.
- Enforce user roles.
- Ensure users can access only their own resources.

## 4.3 Persistence Layer

PostgreSQL stores durable application state.

It stores:

- Users.
- Jobs.
- Job execution logs.
- Idempotency records.
- Outbox events.

Prisma provides type-safe database access.

## 4.4 Queue Infrastructure

Redis and BullMQ coordinate asynchronous job execution.

Responsibilities:

- Queue management.
- Job distribution.
- Execution scheduling.
- Priority handling.
- Retry coordination.
- Delayed execution.
- Worker coordination.

Redis is not the authoritative business database.

## 4.5 Outbox Dispatcher

The dispatcher reads pending events from PostgreSQL and publishes them to BullMQ.

Responsibilities:

- Find unpublished events.
- Claim events safely.
- Publish events to Redis.
- Update publication status.
- Retry failed publications.
- Recover stale event locks.

Multiple dispatcher instances must not publish the same event concurrently without coordination.

Database-level locking or atomic claiming will be used.

## 4.6 Worker Layer

Workers independently execute background jobs.

Responsibilities:

- Consume jobs from BullMQ.
- Validate job payloads.
- Execute registered processors.
- Update job progress.
- Persist results.
- Record execution logs.
- Handle errors.
- Support graceful shutdown.

Workers must not contain HTTP request-handling logic.

## 4.7 Observability Layer

The observability layer provides insight into application behavior.

It includes:

- Pino for structured logging.
- Prometheus for metrics.
- Grafana for visualization.

Important metrics include job throughput, queue latency, execution duration, failure rate, retry count, and worker health.

---

# 5. Backend Layered Architecture

The API will follow this request-processing structure:

```text
HTTP Request
     |
     v
Middleware
     |
     v
Route
     |
     v
Controller
     |
     v
Service
     |
     v
Repository
     |
     v
Prisma
     |
     v
PostgreSQL
```

## 5.1 Controller

Controllers handle HTTP-specific responsibilities.

They should:

- Read request parameters.
- Read validated request data.
- Call the appropriate service.
- Return HTTP responses.

Controllers should not contain database queries or complex business logic.

## 5.2 Service

Services contain business rules.

Examples:

- Verify job ownership.
- Validate job state transitions.
- Enforce retry limits.
- Handle cancellation rules.
- Coordinate database transactions.

## 5.3 Repository

Repositories encapsulate database access.

They should:

- Execute Prisma queries.
- Retrieve records.
- Insert records.
- Update records.
- Handle database-specific operations.

## 5.4 Validator

Zod schemas validate incoming data.

Invalid requests must be rejected before reaching business logic.

---

# 6. Database Architecture

PostgreSQL is the durable source of truth.

The initial database schema contains five core models.

## 6.1 Entity Relationship Diagram

```mermaid
erDiagram
    USER ||--o{ JOB : creates
    USER ||--o{ IDEMPOTENCY_RECORD : owns
    JOB ||--o{ JOB_LOG : generates
    JOB ||--o| IDEMPOTENCY_RECORD : identifies
    JOB ||--o{ OUTBOX_EVENT : produces

    USER {
        uuid id PK
        string name
        string email UK
        string password_hash
        enum role
        datetime created_at
        datetime updated_at
    }

    JOB {
        uuid id PK
        uuid user_id FK
        string type
        string queue_name
        json payload
        enum status
        int priority
        int attempts
        int max_attempts
        int timeout_ms
        datetime scheduled_at
        datetime started_at
        datetime finished_at
    }

    JOB_LOG {
        uuid id PK
        uuid job_id FK
        enum level
        string event
        string message
        json metadata
        datetime created_at
    }

    IDEMPOTENCY_RECORD {
        uuid id PK
        uuid user_id FK
        uuid job_id FK
        string key
        string request_hash
        datetime expires_at
    }

    OUTBOX_EVENT {
        uuid id PK
        uuid job_id FK
        string event_type
        string dedupe_key UK
        json payload
        enum status
        int attempts
        datetime available_at
        datetime locked_at
        string locked_by
        datetime published_at
    }
```

## 6.2 User

Stores user information.

Important fields:

- `id`
- `name`
- `email`
- `passwordHash`
- `role`
- `createdAt`
- `updatedAt`

Email addresses must be unique.

Passwords must never be stored in plaintext.

## 6.3 Job

Represents an asynchronous task.

Important fields:

- `id`
- `userId`
- `type`
- `queueName`
- `payload`
- `status`
- `priority`
- `attempts`
- `maxAttempts`
- `timeoutMs`
- `scheduledAt`
- `startedAt`
- `finishedAt`
- `progress`
- `result`
- `lastError`

The job record represents durable business state.

## 6.4 JobLog

Stores execution history and diagnostic information.

Examples:

- Job created.
- Job queued.
- Job started.
- Progress updated.
- Job failed.
- Retry scheduled.
- Job completed.

## 6.5 IdempotencyRecord

Prevents duplicate job submissions.

It associates an idempotency key with a user and a job.

The request hash helps detect when the same key is reused with a different request payload.

## 6.6 OutboxEvent

Stores events that must eventually be published to the queue.

Important fields include:

- `eventType`
- `dedupeKey`
- `payload`
- `status`
- `attempts`
- `availableAt`
- `lockedAt`
- `lockedBy`
- `publishedAt`

---

# 7. Job Lifecycle

Jobs move through explicitly defined states.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> QUEUED
    PENDING --> SCHEDULED

    SCHEDULED --> QUEUED

    QUEUED --> PROCESSING

    PROCESSING --> COMPLETED
    PROCESSING --> RETRYING
    PROCESSING --> DEAD_LETTER
    PROCESSING --> CANCELLED

    RETRYING --> QUEUED
    RETRYING --> DEAD_LETTER

    QUEUED --> CANCELLED
    SCHEDULED --> CANCELLED

    COMPLETED --> [*]
    DEAD_LETTER --> [*]
    CANCELLED --> [*]
```

## 7.1 State Definitions

| State | Meaning |
|---|---|
| PENDING | Job has been persisted |
| QUEUED | Job is ready for execution |
| SCHEDULED | Job is waiting for its execution time |
| PROCESSING | A worker is executing the job |
| RETRYING | A failed attempt is waiting for retry |
| COMPLETED | Job execution succeeded |
| DEAD_LETTER | Job exhausted its retry policy |
| CANCELLED | Job was cancelled |

The application service will enforce valid state transitions.

---

# 8. Job Submission Flow

The job submission flow uses the Transactional Outbox Pattern.

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant S as Job Service
    participant P as PostgreSQL
    participant O as Outbox Dispatcher
    participant R as Redis/BullMQ
    participant W as Worker

    C->>A: Submit Job
    A->>S: Validate and Process
    S->>P: Begin Transaction
    S->>P: Insert Job
    S->>P: Insert Outbox Event
    S->>P: Commit Transaction

    P-->>A: Transaction Successful
    A-->>C: Job Accepted

    O->>P: Claim Pending Event
    P-->>O: Event Details
    O->>R: Publish Job
    R-->>O: Acknowledge Publication
    O->>P: Mark Event Published

    W->>R: Consume Job
    R-->>W: Job Payload
    W->>P: Update Job Status
    W->>W: Execute Processor
    W->>P: Save Result and Status
```

## 8.1 Why the Transactional Outbox Pattern?

Consider a scenario where:

1. The API saves a job in PostgreSQL.
2. The API tries to publish it to Redis.
3. Redis is unavailable.

Without a transactional outbox, the job could remain in PostgreSQL without ever entering the queue.

The outbox pattern solves this by persisting both the job and its publication event in the same PostgreSQL transaction.

The dispatcher can publish the event later when Redis becomes available.

## 8.2 Dispatcher Reliability

The dispatcher must support:

- Atomic event claiming.
- Multiple dispatcher instances.
- Lock expiration.
- Retry handling.
- Duplicate publication protection.
- Recovery of stale events.

An event may be published more than once if the dispatcher crashes after publishing but before marking the event as published.

Therefore, queue consumers must handle duplicates safely.

---

# 9. Worker Execution Architecture

Workers are separate Node.js processes.

They consume jobs from BullMQ and execute registered processors.

## 9.1 Processor Registry

The processor registry maps job types to their corresponding handlers.

Example conceptual mapping:

```text
email.send       -> Email Processor
report.generate  -> Report Processor
webhook.deliver  -> Webhook Processor
```

This allows new job types to be introduced without putting all execution logic into one large worker function.

## 9.2 Worker Responsibilities

Each worker must:

1. Receive a job.
2. Validate the job payload.
3. Check execution eligibility.
4. Claim or transition the durable job state safely.
5. Execute the corresponding processor.
6. Record progress and logs.
7. Persist the result.
8. Handle failures.
9. Release resources.

## 9.3 Independent Scaling

Multiple worker instances can consume from the same queue.

Worker concurrency must be configurable.

This allows processing capacity to increase without increasing API server capacity.

---

# 10. Reliability and Fault Tolerance

Reliability is a central design goal.

## 10.1 Retry Strategy

Failed jobs may be retried according to a configurable policy.

The planned retry strategy uses exponential backoff with jitter.

Conceptually:

```text
delay = min(maxDelay, baseDelay * 2^attempt) + jitter
```

Retry limits must be enforced.

Permanent failures should not be retried indefinitely.

## 10.2 Dead Letter Queue

Jobs that exhaust their retry attempts are moved into a dead-letter workflow.

The system will support:

- Failure inspection.
- Error history.
- Manual replay.
- Failure categorization.
- Administrative controls.

## 10.3 Idempotency

A job processor may execute more than once.

For example, a worker might successfully perform an external operation and crash before recording the successful result.

If the job is delivered again, the operation could be repeated.

Idempotency protects against these duplicate effects.

Where supported, external services should receive stable idempotency keys.

## 10.4 Stalled Job Recovery

Workers may crash while processing jobs.

BullMQ provides stalled-job detection and recovery mechanisms.

TaskFlow will also reconcile durable job states against queue execution state.

## 10.5 Graceful Shutdown

On shutdown:

1. Stop accepting new HTTP requests.
2. Stop claiming new background jobs.
3. Allow in-flight operations to finish within a defined grace period.
4. Close workers and queue resources.
5. Disconnect database connections.
6. Exit cleanly.

A forced shutdown timeout will prevent processes from hanging indefinitely.

## 10.6 Redis Failure

If Redis becomes unavailable:

- PostgreSQL remains the durable source of truth.
- New jobs can still be persisted if the API/database path is healthy.
- Outbox events remain pending.
- The dispatcher retries publication.
- Queue publication resumes when Redis recovers.

The system must not silently mark unpublished events as successful.

---

# 11. Scheduling and Advanced Queue Management

Future scheduling capabilities include:

- Delayed jobs.
- Scheduled execution.
- Recurring jobs.
- Priority queues.
- Multiple named queues.
- Configurable concurrency.
- Queue-level rate limiting.
- Job dependencies.

Scheduling metadata will be persisted in PostgreSQL.

Redis/BullMQ will coordinate the actual execution timing.

A reconciliation mechanism will help recover scheduled jobs if queue state is lost.

---

# 12. Security Architecture

Security must be applied across all layers.

## 12.1 Authentication

JWT-based access-token authentication.

## 12.2 Password Security

Passwords are hashed using bcrypt.

Plaintext passwords must never be stored or logged.

## 12.3 Authorization

Users can only access resources they own unless explicitly authorized through an administrative role.

## 12.4 Input Validation

Zod validates request bodies, query parameters, and route parameters.

## 12.5 Rate Limiting

API rate limits protect endpoints from abuse.

Additional limits may be applied to expensive job submission operations.

## 12.6 Secret Management

Database URLs, Redis credentials, and JWT secrets must be stored in environment variables or a secure secret manager.

Sensitive information must never appear in Git history or logs.

---

# 13. Observability Architecture

The system will use three primary observability components.

## 13.1 Pino

Structured application logging.

Every important request and job execution should have correlation identifiers where appropriate.

## 13.2 Prometheus

Metrics will include:

- API request count.
- API latency.
- Jobs submitted.
- Jobs completed.
- Jobs failed.
- Queue waiting time.
- Job processing duration.
- Retry count.
- Worker utilization.
- Outbox backlog.
- Dispatcher failures.

## 13.3 Grafana

Grafana dashboards will display:

- Queue health.
- Worker health.
- API performance.
- Job throughput.
- Failure rates.
- Outbox processing status.

---

# 14. Testing Strategy

TaskFlow will use multiple levels of testing.

| Test Type | Purpose |
|---|---|
| Unit Tests | Verify isolated business logic |
| Integration Tests | Verify database and queue interactions |
| API Tests | Verify HTTP endpoints |
| End-to-End Tests | Verify complete job workflows |
| Load Tests | Evaluate performance under concurrent load |
| Failure Tests | Verify recovery from infrastructure and worker failures |

Important failure scenarios include:

- Redis unavailable during publication.
- Dispatcher crash after queue publication.
- Worker crash during execution.
- Duplicate job delivery.
- Database connection interruption.
- Job timeout.
- Retry exhaustion.
- Concurrent cancellation and execution requests.

---

# 15. Deployment Architecture

The intended deployment architecture will use separate runtime processes.

```text
                 Load Balancer
                      |
             +--------+--------+
             |                 |
          API 1              API 2
             |                 |
             +--------+--------+
                      |
                 PostgreSQL
                      |
                Outbox Events
                      |
                 Dispatcher
                      |
                    Redis
                      |
             +--------+--------+
             |        |        |
          Worker 1 Worker 2 Worker N
```

Docker will be used to provide consistent runtime environments.

The deployment strategy will support independent scaling of API and worker processes.

---

# 16. Architectural Decisions

| Decision | Reason |
|---|---|
| PostgreSQL as source of truth | Durable business state |
| Redis for queue coordination | Efficient asynchronous processing |
| BullMQ | Job lifecycle and worker coordination |
| Prisma ORM | Type-safe database access |
| Transactional Outbox | Reliable database-to-queue publication |
| At-least-once delivery | Practical recovery from distributed failures |
| Idempotent processors | Safe handling of duplicate execution |
| Modular monolith | Maintainability without premature microservices |
| Independent workers | Horizontal processing scalability |
| Pino | Structured application logs |
| Prometheus and Grafana | Operational visibility |

---

# 17. Implementation Status

This document defines the target architecture. Implementation will happen incrementally.

| Component | Status |
|---|---|
| Express foundation | Completed |
| Logging and error handling foundation | Completed |
| Neon PostgreSQL | Connected |
| Prisma 7 configuration | Completed |
| Initial database schema | Completed |
| Initial migration | Applied |
| Runtime database connection | Verified |
| Authentication | Pending |
| Job Management API | Pending |
| Redis integration | Pending |
| BullMQ integration | Pending |
| Worker processes | Pending |
| Transactional Outbox | Pending |
| Retry and DLQ handling | Pending |
| Scheduling | Pending |
| Prometheus and Grafana | Pending |
| Automated testing | Pending |
| Docker deployment | Pending |
| React dashboard | Pending |

---

# 18. Non-Negotiable Engineering Rules

All future implementation must respect these rules:

1. Never execute long-running background tasks inside API request handlers.
2. Never treat Redis as the durable source of truth.
3. Persist jobs and outbox events in the same database transaction.
4. Design workers and processors to handle duplicate delivery.
5. Enforce job ownership at the service or repository boundary.
6. Validate all external input.
7. Keep database operations out of controllers.
8. Use Prisma migrations for tracked schema changes.
9. Never expose secrets in source code or logs.
10. Implement graceful shutdown for API, dispatcher, and worker processes.
11. Add tests for important failure scenarios.
12. Document significant architectural changes.

---

# 19. Future Enhancements

Potential extensions after the core system is stable:

- Multi-tenant job isolation.
- Webhook delivery and notification system.
- Job dependency workflows.
- Circuit breakers for external services.
- Adaptive worker concurrency.
- Advanced queue analytics.
- Distributed tracing.
- Event-driven integrations.

These enhancements must not compromise the reliability of the core job-processing system.

---

**TaskFlow is designed as a practical exploration of distributed systems engineering, reliable asynchronous execution, and scalable backend architecture.**