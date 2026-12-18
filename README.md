# WarmthBridge — Winter Relief Dispatch

**A cloud-backed winter-relief coordination platform connecting distribution centres, shelters, and volunteers.**

WarmthBridge helps coordinators manage relief inventory, understand shelter demand, plan multi-centre pickups, and track deliveries. The application includes a browser-based dashboard, a Python backend deployed with AWS Lambda, and an optional local demo mode for development and presentations.

> **Project status:** This README describes the implementation present in this repository. Some AWS integrations are optional and require the corresponding AWS resources and environment variables to be configured.

---


### Request flow

1. The browser dashboard sends HTTP requests through the configured Lambda Function URL.
2. `backend/handler.py` acts as the Lambda entry point and routes each request to a service module.
3. Service modules read and update application records through `backend/db.py` and Amazon DynamoDB.
4. Optional integrations provide delivery-photo storage (Amazon S3), driving directions (Amazon Location Service), and natural-language dispatch explanations (Amazon Bedrock).
5. The Lambda handler returns JSON responses to the frontend, which refreshes the dashboard.

The repository does **not** use FastAPI or API Gateway in this deployment path: it uses an AWS Lambda Function URL and a lightweight Python request router.

---

## Features

- **Relief inventory management** — maintain blanket and jacket stock across distribution centres.
- **Shelter requests** — create and update item requirements, with allocated, delivered, and remaining quantities.
- **Volunteer coordination** — maintain a volunteer roster and associate volunteers with active claims.
- **Atomic stock claims** — use DynamoDB conditional updates and transactions to prevent conflicting claims and double allocation.
- **Claim lifecycle** — claim, release, redirect, and confirm delivery of relief bundles.
- **Dispatch recommendations** — build single-centre and multi-centre pickup suggestions using available stock and geographic distance.
- **Interactive relief map** — visualize centres, shelters, and volunteer activity with MapLibre GL.
- **Volunteer GPS updates** — submit browser geolocation while a volunteer is handling an active claim.
- **Delivery proof photos** — optionally upload JPEG, PNG, or WebP evidence directly to S3 using presigned URLs.
- **AI dispatch assistant** — optionally use Amazon Bedrock to turn route and operational context into a concise natural-language recommendation.
- **Local demo mode** — run the frontend against a browser-local demo engine without connecting to the AWS backend.

## How dispatch recommendations work

The backend's `compute_best_routes()` function in `backend/services/agent.py`:

1. Aggregates available stock by distribution centre and item type.
2. Finds open shelter requirements.
3. Checks whether one centre can fulfil a requirement.
4. If necessary, combines stock from multiple centres to cover as much of the open requirement as possible.
5. Estimates the chained pickup-to-shelter distance using the Haversine formula.
6. Ranks recommendations using trip savings, quantity fulfilled, and estimated distance.

This is a **greedy heuristic**, not a globally optimal vehicle-routing solver. When configured, Amazon Location Service can calculate driving directions for individual route requests. The optional Bedrock integration explains the top recommendations; the deterministic route calculation remains in the Python service.

---

## Technology stack

| Layer | Technology | Role |
|---|---|---|
| Frontend | HTML, CSS, vanilla JavaScript | Dashboard and interactions |
| Map | MapLibre GL JS | Interactive map visualization |
| Backend runtime | Python on AWS Lambda | HTTP request handling and business logic |
| HTTP entry point | AWS Lambda Function URL | Exposes the Lambda handler over HTTP |
| Database | Amazon DynamoDB | Inventory, shelters, requests, claims, volunteers |
| Object storage | Amazon S3 (optional) | Delivery proof photos |
| AI | Amazon Bedrock (optional) | Natural-language dispatch assistance |
| Geospatial | Amazon Location Service (optional) | Driving route calculations |
| Python AWS SDK | Boto3 | Access to AWS services |

---

## Repository structure

```text
WinterHacks-main/
├── README.md
├── docs/
│   └── architecture.png
├── backend/
│   ├── handler.py             # Lambda Function URL entry point and API routing
│   ├── db.py                  # DynamoDB access and transaction helpers
│   ├── models.py              # Table names, constants, validation and helpers
│   ├── seed_data.json         # Demo centres, shelters, stock and requests
│   └── services/
│       ├── agent.py           # Dispatch recommendations and optional Bedrock
│       ├── claims.py          # Claim, release, redirect and delivery workflows
│       ├── geo.py             # GPS updates and route calculations
│       ├── media.py           # S3 presigned upload and photo URL helpers
│       ├── requests.py        # Shelter requirement management
│       ├── stock.py           # Inventory and application state
│       └── volunteers.py      # Volunteer roster management
└── frontend/
    ├── index.html             # Dashboard markup
    ├── styles.css             # Application styling
    ├── app.js                 # UI events and application orchestration
    ├── api.js                 # AWS API / local demo abstraction
    ├── config.js              # Frontend AWS endpoint and map configuration
    ├── engine.js              # Browser-local demo implementation
    ├── map.js                 # MapLibre map behavior
    └── render.js              # Dashboard rendering
```

---

## Run the frontend locally

The local demo uses `frontend/engine.js` and stores its demo state in the browser's `localStorage`.

1. Clone the repository:

   ```bash
   git clone <your-repository-url>
   cd WinterHacks-main
   ```

2. Start a simple static web server from the frontend directory:

   ```bash
   cd frontend
   python3 -m http.server 8000
   ```

3. Open [http://localhost:8000](http://localhost:8000) in your browser.
4. Keep the application in **Local Demo** mode to use the browser-local demo engine.

The frontend loads MapLibre GL JS and fonts from external CDNs, so an internet connection is needed for those external assets.

---

## Connect the AWS backend

The frontend's `frontend/config.js` contains the API endpoint and region configuration:

```javascript
window.APP_CONFIG = {
  API_BASE_URL: "YOUR_LAMBDA_FUNCTION_URL",
  AWS_REGION: "ap-southeast-2",
  LOCATION_API_KEY: "",
  LOCATION_MAP_STYLE: "Standard",
  CLAIM_TTL_MINUTES: 0,
  POLL_SECONDS: 8
};
```

To use the cloud backend:

1. Create the required DynamoDB tables using the key schema expected by the service modules.
2. Package and deploy the `backend/` Python code and its dependencies to AWS Lambda. The Lambda handler setting should point to `handler.lambda_handler` (with the deployment package arranged so the backend modules are importable).
3. Configure the Lambda Function URL and its CORS settings for the frontend origin and required HTTP methods/headers.
4. Set the Lambda execution role permissions for the DynamoDB tables and any optional AWS services enabled below.
5. Put the Function URL in `frontend/config.js` as `API_BASE_URL`.
6. Serve the frontend over HTTP/HTTPS and switch the application to **AWS Live** mode.

### DynamoDB tables

The backend reads table names from environment variables, with these defaults:

| Environment variable | Default table | Partition key used by the code |
|---|---|---|
| `POINTS_TABLE` | `Points` | `point_id` |
| `SHELTERS_TABLE` | `Shelters` | `shelter_id` |
| `BUNDLES_TABLE` | `Bundles` | `bundle_id` |
| `REQUESTS_TABLE` | `Requests` | `request_id` |
| `CLAIMS_TABLE` | `Claims` | `claim_id` |
| `VOLUNTEERS_TABLE` | `Volunteers` | `volunteer_id` |

The seed data is in `backend/seed_data.json`. The handler can seed empty tables through the Lambda console test event `{"action":"seed"}`. The normal `GET /state` path also seeds empty core tables when needed. Seeding only fills tables that are empty; review the data and target AWS account before running it.

### Optional AWS integrations

| Environment variable | Enables | Notes |
|---|---|---|
| `PHOTO_BUCKET` | Amazon S3 delivery photos | The bucket must exist; configure S3 CORS to allow browser `PUT` uploads from your frontend origin. |
| `ROUTE_CALCULATOR` | Amazon Location driving routes | Must match an existing route calculator in the configured region. If unavailable or unset, the route helper falls back to a Haversine-based distance and estimated duration. |
| `BEDROCK_MODEL_ID` | Amazon Bedrock dispatch assistant | The model must be available to the AWS account/region and permitted by the Lambda execution role. If unset or the call fails, the deterministic route recommendation is returned. |
| `AWS_REGION` | AWS service region | Defaults to `ap-southeast-2`. |
| `CLAIM_TTL_SECONDS` | Automatic claim expiry | Defaults to `0` (disabled). |

The Lambda execution role should follow least-privilege principles and grant only the actions and resources required by the enabled integrations.

---

## API endpoints

The Lambda handler currently routes these endpoints:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/state` | Fetch dashboard state and seed empty core tables if needed |
| `POST` | `/claim` | Claim inventory for a shelter request |
| `POST` | `/release` | Release a volunteer's claim |
| `POST` | `/redirect` | Redirect a claim to another shelter request |
| `POST` | `/deliver` | Confirm delivery and optionally attach a photo key |
| `POST` | `/photo/upload-url` | Generate an S3 presigned upload URL |
| `POST` | `/volunteer` | Add a volunteer |
| `POST` | `/volunteer/location` | Update volunteer GPS coordinates for active claims |
| `POST` | `/agent/recommend` | Generate route recommendations and dispatch advice |
| `POST` | `/route/calc` | Calculate a route between two coordinates |
| `POST` | `/request` | Create or add to a shelter request |
| `POST` | `/request/update` | Update a shelter's required quantity |
| `POST` | `/bundle` | Add inventory to a distribution centre |

All request and response bodies are JSON. The Lambda Function URL's CORS configuration must permit the frontend origin.

---

## Important implementation notes

- The AWS endpoint in `frontend/config.js` is deployment-specific. Replace it with your own Function URL before publishing or deploying your own copy.
- Do not commit AWS access keys, secret keys, credentials, private bucket information, or other secrets. Use Lambda environment variables and an IAM execution role rather than embedding credentials in source code.
- The current dispatch ranking is heuristic-based and uses geographic estimates; it does not account for live traffic, vehicle capacity, or a globally optimized multi-vehicle schedule.
- GPS access requires user permission and a secure browser context (localhost or HTTPS in typical browsers).
- The repository does not currently include a dedicated automated test suite or an infrastructure-as-code deployment template.

## Potential next steps

- Upgrade dispatch planning to a constraint-aware Vehicle Routing Problem (VRP) solver.
- Assign volunteers automatically using proximity, availability, and workload.
- Add urgency-aware shelter prioritization and delivery time windows.
- Introduce push notifications or a real-time event channel for dispatch updates.
- Add authentication and role-based permissions for coordinators, volunteers, and shelters.
- Support offline-first volunteer workflows with safe synchronization when connectivity returns.
- Add automated tests for transaction conflicts, request updates, claim expiry, and delivery workflows.

---

## License

No license file is currently included. Add a `LICENSE` file before distributing the project under an open-source license.
