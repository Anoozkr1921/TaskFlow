# TaskFlow — Distributed Background Job Processing & Management Platform

TaskFlow is a backend-focused distributed job processing and management platform designed to schedule, execute, monitor, and manage background tasks reliably.

The platform is being built with a focus on backend engineering, distributed systems, fault tolerance, scalability, database consistency, and observability.

It aims to provide reliable asynchronous job execution through independent API, dispatcher, and worker processes, backed by PostgreSQL, Redis, and BullMQ.

> **Project Status:** Active Development  
> **Architecture:** Modular Monolith + Independent Background Workers

---

## Table of Contents

- [Overview](#overview)
- [Objectives](#objectives)
- [System Architecture](#system-architecture)
- [Technology Stack](#technology-stack)
- [Core Features](#core-features)
- [Database Design](#database-design)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Database & Prisma Commands](#database--prisma-commands)
- [API Documentation](#api-documentation)
- [Reliability and Fault Tolerance](#reliability-and-fault-tolerance)
- [Security](#security)
- [Observability](#observability)
- [Testing](#testing)
- [Development Roadmap](#development-roadmap)
- [Engineering Principles](#engineering-principles)

---

## Overview

Traditional applications often execute time-consuming operations directly within HTTP request-response cycles. This can lead to slow responses, poor scalability, and request failures.

TaskFlow addresses this problem by moving long-running operations into background workers.

Users will be able to:

- Submit background jobs through REST APIs.
- Schedule jobs for future execution.
- Monitor job execution and progress.
- Configure priorities and retry policies.
- Inspect execution logs and failure details.
- Cancel or retry eligible jobs.
- Manage jobs through a centralized dashboard.

The system is designed to support multiple API instances and independently scalable worker processes.

---

## Objectives

The primary engineering objectives are:

1. Build a scalable asynchronous job processing architecture.
2. Maintain PostgreSQL as the durable source of truth.
3. Use Redis and BullMQ for distributed queue coordination.
4. Implement reliable job delivery using the Transactional Outbox Pattern.
5. Handle failures through retries, backoff strategies, and dead-letter queues.
6. Prevent duplicate effects through idempotent job processing.
7. Implement authentication and authorization.
8. Provide structured logging and system-level monitoring.
9. Support horizontal scaling of workers.
10. Containerize the application for consistent deployment.

---

## System Architecture

TaskFlow follows a modular backend architecture with independently scalable API, dispatcher, and worker processes.

### High-Level Architecture

```mermaid
flowchart TB
    U["Users / API Clients"]
    FE["React Dashboard"]
    LB["Load Balancer"]

    U --> LB
    FE --> LB

    subgraph API["API Layer"]
        A1["API Instance 1"]
        A2["API Instance 2"]
        AUTH["Authentication"]
        VALID["Validation and Rate Limiting"]
        JOBAPI["Job Management API"]

        A1 --> AUTH
        A2 --> AUTH
        AUTH --> VALID
        VALID --> JOBAPI
    end

    LB --> A1
    LB --> A2

    subgraph DB["Persistence Layer"]
        PG[("Neon PostgreSQL")]
        OUT["Transactional Outbox"]
    end

    JOBAPI --> PG
    JOBAPI --> OUT

    subgraph QUEUE["Queue Infrastructure"]
        DISP["Outbox Dispatcher"]
        REDIS[("Redis")]
        BULL["BullMQ Queues"]
        DLQ["Dead Letter Queue"]

        DISP --> REDIS
        REDIS --> BULL
        BULL --> DLQ
    end

    OUT --> DISP
    DISP --> PG

    subgraph WORKERS["Worker Layer"]
        W1["Worker 1"]
        W2["Worker 2"]
        WN["Worker N"]
        REG["Processor Registry"]

        W1 --> REG
        W2 --> REG
        WN --> REG
    end

    BULL --> W1
    BULL --> W2
    BULL --> WN

    REG --> EXT["Job Handlers / External Services"]
    WORKERS --> PG

    subgraph OBS["Observability"]
        LOG["Structured Logs"]
        MET["Prometheus Metrics"]
        GRAF["Grafana Dashboards"]
    end

    API --> LOG
    WORKERS --> LOG
    API --> MET
    WORKERS --> MET
    MET --> GRAF
```

### Architecture Components

| Component | Responsibility |
|---|---|
| API Layer | Accepts requests and manages jobs |
| Authentication | Verifies users and permissions |
| PostgreSQL | Stores durable application data |
| Transactional Outbox | Reliably records events that must be published |
| Outbox Dispatcher | Publishes pending events to Redis/BullMQ |
| Redis | Provides queue coordination and temporary queue state |
| BullMQ | Manages background job execution |
| Workers | Execute registered job processors |
| Dead Letter Queue | Holds jobs that exhaust their retry policy |
| Prometheus | Collects application and worker metrics |
| Grafana | Visualizes system health and performance |

### Architectural Decision

TaskFlow uses a **modular monolith for the API** rather than immediately splitting everything into microservices.

The dispatcher and workers run as separate processes and can scale independently.

This keeps the system manageable while demonstrating important distributed systems concepts.

---

## Technology Stack

| Layer | Technology |
|---|---|
| Language | TypeScript |
| Runtime | Node.js |
| Backend Framework | Express 5 |
| Database | PostgreSQL |
| Database Hosting | Neon |
| ORM | Prisma 7 |
| Database Adapter | Prisma Neon Adapter |
| Queue Management | BullMQ |
| Queue Storage | Redis |
| Redis Client | ioredis |
| Authentication | JWT |
| Validation | Zod |
| Password Hashing | bcrypt |
| Logging | Pino |
| Testing | Jest, Supertest |
| Frontend | React, TypeScript |
| Metrics | Prometheus |
| Monitoring | Grafana |
| Containerization | Docker |
| Load Testing | k6 |
| Version Control | Git and GitHub |

---

## Core Features

The following features define the intended platform.

### Job Management

- Submit background jobs.
- Retrieve job details.
- List jobs with pagination and filters.
- Track execution status.
- Monitor job progress.
- Cancel eligible jobs.
- Retry failed jobs.
- Configure job priorities.

### Queue Management

- Multiple named queues.
- Priority-based execution.
- Configurable worker concurrency.
- Delayed and scheduled jobs.
- Independent worker processes.
- Queue monitoring.

### Reliability

- Automatic retries.
- Exponential backoff with jitter.
- Dead-letter queue.
- Idempotent job processing.
- Transactional Outbox Pattern.
- Stalled-job recovery.
- Graceful worker shutdown.
- Failure tracking and recovery.

### Scheduling

- Delayed job execution.
- Scheduled jobs.
- Recurring jobs.
- Configurable execution times.

### Monitoring

- Job execution logs.
- Job processing duration.
- Queue waiting time.
- Success and failure rates.
- Worker health.
- Queue throughput.

---

## Database Design

PostgreSQL is the durable source of truth for TaskFlow.

The initial database schema contains five core models.

| Model | Purpose |
|---|---|
| User | Stores user accounts and roles |
| Job | Stores job information, payloads, status, and results |
| JobLog | Stores execution logs and events |
| IdempotencyRecord | Prevents duplicate job submissions |
| OutboxEvent | Stores events waiting to be published |

### Database Relationships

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
        datetime scheduled_at
        datetime created_at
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
        datetime published_at
    }
```

### Job Lifecycle

The job lifecycle is designed around explicit states:

```text
PENDING
   |
   v
QUEUED
   |
   v
PROCESSING
   |
   +------> COMPLETED
   |
   +------> RETRYING
   |           |
   |           v
   |       PROCESSING
   |
   +------> DEAD_LETTER
   |
   +------> CANCELLED
```

A separate `SCHEDULED` state is used for jobs awaiting their execution time.

Valid state transitions will be enforced through application-level business logic.

---

## Project Structure

The repository is organized into separate frontend, backend, and infrastructure components.

```text
TaskFlow/
│
├── backend/
│   ├── src/
│   │   ├── config/
│   │   │   ├── env.ts
│   │   │   ├── database.ts
│   │   │   ├── redis.ts
│   │   │   ├── queue.ts
│   │   │   └── logger.ts
│   │   │
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── users/
│   │   │   ├── jobs/
│   │   │   └── logs/
│   │   │
│   │   ├── queues/
│   │   ├── workers/
│   │   │   └── processors/
│   │   ├── outbox/
│   │   ├── middleware/
│   │   ├── services/
│   │   ├── observability/
│   │   ├── scripts/
│   │   ├── utils/
│   │   │
│   │   ├── generated/
│   │   │   └── prisma/
│   │   │
│   │   ├── app.ts
│   │   ├── server.ts
│   │   ├── worker.ts
│   │   └── dispatcher.ts
│   │
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/
│   │
│   ├── tests/
│   │   ├── unit/
│   │   ├── integration/
│   │   ├── api/
│   │   └── e2e/
│   │
│   ├── prisma.config.ts
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   └── .env
│
├── frontend/
│
├── infrastructure/
│   ├── prometheus/
│   │   └── prometheus.yml
│   └── grafana/
│       └── dashboards/
│
├── docker-compose.yml
├── .gitignore
└── README.md
```

> This is the target structure. Directories and files will be added as their corresponding modules are implemented.

---

## Getting Started

### Prerequisites

Install the following tools:

- Node.js
- npm
- Git
- PostgreSQL-compatible database (Neon)
- Redis (for queue functionality)
- VS Code or another code editor

### 1. Clone the Repository

```bash
git clone https://github.com/Anoozkr1921/TaskFlow.git
cd TaskFlow
```

### 2. Navigate to Backend

```bash
cd backend
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Create a `.env` file inside the `backend/` directory.

Refer to the [Environment Variables](#environment-variables) section.

### 5. Generate Prisma Client

```bash
npx prisma generate
```

### 6. Apply Database Migrations

```bash
npx prisma migrate dev
```

### 7. Start the Development Server

```bash
npm run dev
```

The API currently exposes its health endpoint at:

```text
http://localhost:5000/api/v1/health
```

---

## Environment Variables

The backend uses environment variables for database connections and application configuration.

Example `.env.example`:

```env
# Application
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:5173

# Neon PostgreSQL
DATABASE_URL="postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require"
DATABASE_URL_UNPOOLED="postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require"

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

# Authentication
JWT_ACCESS_SECRET=replace_with_a_secure_random_secret
JWT_ACCESS_EXPIRES_IN=15m
```

**Important:**

- `DATABASE_URL` is the pooled Neon connection used by the application.
- `DATABASE_URL_UNPOOLED` is the direct Neon connection used by Prisma CLI migrations.
- Redis and JWT variables will be used as their corresponding modules are implemented.
- Never commit `.env` to GitHub.
- Never expose database credentials or JWT secrets publicly.

---

## Database & Prisma Commands

Run all Prisma commands from the `backend/` directory.

### Schema Management

| Command | Description |
|---|---|
| `npx prisma format` | Format Prisma schema |
| `npx prisma validate` | Validate Prisma schema |
| `npx prisma generate` | Generate Prisma Client |
| `npx prisma version` | Display Prisma version |

### Migrations

| Command | Description |
|---|---|
| `npx prisma migrate dev --name init` | Create and apply initial migration |
| `npx prisma migrate dev --name migration_name` | Create and apply a new migration |
| `npx prisma migrate status` | Check migration status |
| `npx prisma migrate deploy` | Apply pending production migrations |
| `npx prisma migrate reset` | Reset development database |
| `npx prisma migrate resolve --applied migration_name` | Mark a migration as applied |
| `npx prisma migrate resolve --rolled-back migration_name` | Mark a migration as rolled back |

### Database Inspection

| Command | Description |
|---|---|
| `npx prisma studio` | Open visual database interface |
| `npx prisma db pull` | Introspect existing database |
| `npx prisma db push` | Synchronize schema without migration history |

For this project, migrations are the preferred method of managing database schema changes.

### Recommended Development Workflow

Whenever the Prisma schema changes:

```bash
npx prisma format
npx prisma validate
npx prisma migrate dev --name meaningful_name
npx prisma migrate status
```

`migrate dev` normally generates Prisma Client when necessary.

**Warning:** Avoid running `migrate reset` against a database containing important data.

---

## API Documentation

All API endpoints will follow the versioned base path:

```text
/api/v1
```

### Current Endpoint

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/v1/health` | Check API health |

### Planned Authentication Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/v1/auth/register` | Register a user |
| POST | `/api/v1/auth/login` | Authenticate a user |
| GET | `/api/v1/auth/me` | Get authenticated user |

### Planned Job Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/v1/jobs` | Submit a new job |
| GET | `/api/v1/jobs` | List jobs |
| GET | `/api/v1/jobs/:id` | Get job details |
| POST | `/api/v1/jobs/:id/cancel` | Cancel a job |
| POST | `/api/v1/jobs/:id/retry` | Retry an eligible job |
| GET | `/api/v1/jobs/:id/logs` | Retrieve job logs |

These job and authentication endpoints are part of the planned API, not yet implemented.

---

## Reliability and Fault Tolerance

Reliability is a central design goal of TaskFlow.

### Transactional Outbox Pattern

The system will use a transactional outbox to avoid losing job publication events.

The API will persist the job and its corresponding outbox event in the same PostgreSQL transaction.

A separate dispatcher will publish pending events to BullMQ.

This avoids the dual-write problem between PostgreSQL and Redis.

### Retry Strategy

Failed jobs will support configurable retry attempts.

The intended retry strategy includes exponential backoff with jitter to reduce synchronized retry spikes.

### Idempotency

Idempotency keys will prevent duplicate job submissions and help protect against duplicate execution effects.

### Dead Letter Queue

Jobs that exhaust their retry attempts will be moved to a dead-letter workflow for inspection and possible manual replay.

### Delivery Semantics

The system is designed around **at-least-once job delivery**.

Exactly-once execution cannot be guaranteed merely by using a queue. Job handlers must therefore be designed to be idempotent.

---

## Security

The platform will incorporate the following security mechanisms:

- JWT-based authentication.
- Password hashing using bcrypt.
- Role-based authorization.
- Zod request validation.
- Helmet security headers.
- CORS configuration.
- API rate limiting.
- User-level resource ownership checks.
- Secure environment variable management.
- Sanitized error responses.
- Redaction of sensitive information from logs.

---

## Observability

TaskFlow will use structured logging and metrics to monitor application health and background processing.

### Logging

Pino will provide structured JSON logging.

Important events will include:

- API requests.
- Job submission.
- Job execution.
- Job completion.
- Retry attempts.
- Worker failures.
- Queue events.

### Metrics

Prometheus will collect metrics such as:

- Jobs submitted.
- Jobs completed.
- Jobs failed.
- Queue waiting time.
- Job execution duration.
- Worker utilization.
- Retry counts.
- API request latency.

### Dashboards

Grafana will visualize queue health, worker performance, and application-level metrics.

---

## Testing

The project will use multiple levels of testing.

| Testing Type | Technology | Purpose |
|---|---|---|
| Unit Testing | Jest | Test individual functions and services |
| Integration Testing | Jest | Test database and queue interactions |
| API Testing | Supertest | Test HTTP endpoints |
| End-to-End Testing | Jest / Supertest | Verify complete workflows |
| Load Testing | k6 | Measure performance under load |

Testing will focus on correctness, failure scenarios, concurrency, and system reliability.

---

## Development Roadmap

TaskFlow is being developed incrementally.

| Phase | Work | Status |
|---|---|---|
| 1 | Project foundation and Express setup | Completed |
| 2 | Neon PostgreSQL and Prisma configuration | Completed |
| 3 | Initial database schema and migrations | Completed |
| 4 | Authentication and authorization | Planned |
| 5 | Job management APIs | Planned |
| 6 | Redis and BullMQ integration | Planned |
| 7 | Independent worker processes | Planned |
| 8 | Transactional Outbox Pattern | Planned |
| 9 | Retries, idempotency, and dead-letter handling | Planned |
| 10 | Scheduling and advanced queue management | Planned |
| 11 | Prometheus and Grafana observability | Planned |
| 12 | Automated testing and load testing | Planned |
| 13 | Docker and deployment | Planned |
| 14 | React management dashboard | Planned |
| 15 | Documentation and performance optimization | Planned |

---

## Engineering Principles

TaskFlow is being developed around the following principles:

1. **Separation of Concerns:** Keep controllers, services, repositories, and infrastructure responsibilities separate.
2. **Database as Source of Truth:** PostgreSQL stores durable application state.
3. **Reliability over Convenience:** Design for failures, retries, and recovery.
4. **Idempotency:** Protect against duplicate requests and repeated job execution.
5. **Horizontal Scalability:** Allow independent scaling of API and worker processes.
6. **Observability:** Make application behavior measurable and traceable.
7. **Security by Design:** Validate inputs and enforce authentication and authorization.
8. **Maintainability:** Prefer modular, testable, and well-documented code.

---

## License

This project is currently under active development.

License information will be added when the project is ready for public distribution.

---

**Built as a backend engineering project to explore distributed job processing, system design, and reliable asynchronous execution.**