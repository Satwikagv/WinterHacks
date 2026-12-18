/**
 * Blanket Run — AWS Lambda, S3 & Amazon Location Service Configuration
 *
 * 1. API_BASE_URL: Already connected to your live AWS Lambda Function URL.
 * 2. LOCATION_API_KEY: Paste your Amazon Location Service v2 API Key here to render
 *    official AWS vector maps. Leave blank to preview with OpenStreetMap tiles.
 */
window.APP_CONFIG = {
  API_BASE_URL: "https://5w3ls32nty3wj4n233y42n7cxi0zfroy.lambda-url.ap-southeast-2.on.aws",
  AWS_REGION: "ap-southeast-2",
  LOCATION_API_KEY: "",
  LOCATION_MAP_STYLE: "Standard", // Standard | Monochrome | Hybrid | Satellite
  CLAIM_TTL_MINUTES: 120,
  POLL_SECONDS: 8
};
