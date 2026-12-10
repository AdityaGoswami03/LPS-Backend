# LinkedIn Post Scheduler

## Setup Instructions

### Prerequisites
- **Node.js** `>= 20`
- **Docker** (for Redis) or a local Redis server on `localhost:6379`
- **MongoDB** connection URI (database name: `LSP-db`)
- **LinkedIn Developer App** with **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn** enabled, and redirect URI set to `http://localhost:5000/api/auth/linkedin/callback`

### 1. Start Redis

```bash
cd LPS-Backend
docker compose up -d
```

### 2. Configure & Start the Backend (`http://localhost:5000`)

```bash
cd LPS-Backend
npm install
```

Copy `.env.example` to `.env` and fill in your credentials (`MONGODB_URI`, `JWT_SECRET`, `ENCRYPTION_KEY`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`), then start the API and embedded BullMQ worker:

```bash
npm start
```

> To run the worker in a separate process, set `RUN_WORKER_IN_API=false` in `.env` and run `npm run worker` in another terminal.

### 3. Configure & Start the Frontend (`http://localhost:5173`)

```bash
cd LPS-Frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. (Optional: copy `.env.example` to `.env` to override `VITE_API_BASE_URL`.)

### 4. Run Tests & Build

```bash
# Backend tests
cd LPS-Backend
npm test

# Frontend lint & build
cd LPS-Frontend
npm run lint
npm run build
```

---

## Database Schema (`LSP-db`)

### 1. `linkedin_connections`

| Field | Type | Description |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `linkedinId` | `String` | Unique LinkedIn member ID (`sub`) |
| `personUrn` | `String` | LinkedIn author URN (`urn:li:person:<linkedinId>`) |
| `name` | `String` | Account holder display name |
| `email` | `String` | Account holder email |
| `avatarUrl` | `String` | Profile photo URL |
| `accountLabel` | `String` | Optional label for custom OAuth connections |
| `scopes` | `String[]` | Granted OAuth scopes |
| `customClientId` | `String` | Optional custom OAuth client ID (`select: false`) |
| `encryptedClientSecret` | `String` | AES-256-GCM encrypted custom client secret (`select: false`) |
| `customRedirectUri` | `String` | Optional custom redirect URI (`select: false`) |
| `encryptedAccessToken` | `String` | AES-256-GCM encrypted access token (`select: false`) |
| `encryptedRefreshToken` | `String` | AES-256-GCM encrypted refresh token (`select: false`) |
| `tokenExpiresAt` | `Date` | Access token expiration timestamp |
| `lastSyncedAt` | `Date` | Last OAuth sync timestamp |
| `createdAt`, `updatedAt` | `Date` | Mongoose timestamps |

### 2. `scheduled_posts`

| Field | Type | Description |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `connectionId` | `ObjectId` | Reference to `linkedin_connections._id` |
| `authorUrn` | `String` | LinkedIn author URN |
| `content` | `String` | Post text (1–3000 characters) |
| `contentHash` | `String` | SHA-256 hash of normalized content |
| `scheduledAt` | `Date` | Target publish date and time |
| `status` | `String` | `scheduled`, `processing`, `published`, or `failed` |
| `idempotencyKey` | `String` | Unique key preventing duplicate jobs |
| `bullmqJobId` | `String` | Deterministic BullMQ job ID (`post-<_id>`) |
| `linkedinPostId` | `String` | Returned LinkedIn post URN once published |
| `attempts` | `Number` | Number of publish attempts made |
| `maxAttempts` | `Number` | Maximum retry attempts (default `5`) |
| `simulateTransientFailuresRemaining` | `Number` | Demo counter for simulated 503 retries |
| `lastError` | `Object` | Latest error `{ attempt, message, code, statusCode, isTransient, occurredAt }` |
| `errorHistory` | `Object[]` | History of errors across attempts |
| `publishedAt` | `Date` | Timestamp when published to LinkedIn |
| `createdAt`, `updatedAt` | `Date` | Mongoose timestamps |

### 3. `worker_logs`

| Field | Type | Description |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `connectionId` | `ObjectId` | Reference to `linkedin_connections._id` |
| `postId` | `ObjectId` | Reference to `scheduled_posts._id` (nullable) |
| `level` | `String` | `info`, `warn`, `error`, or `success` |
| `message` | `String` | Worker or scheduler event message |
| `createdAt` | `Date` | Log creation timestamp |
