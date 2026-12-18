/**
 * WarmthBridge — AWS Lambda, DynamoDB, S3, Amazon Bedrock & Amazon Location Service Config
 *
 * 1. API_BASE_URL: Live AWS Lambda Function URL.
 * 2. LOCATION_API_KEY: Optional Amazon Location Service v2 API Key for AWS vector maps.
 */
window.APP_CONFIG = {
  API_BASE_URL: "https://5w3ls32nty3wj4n233y42n7cxi0zfroy.lambda-url.ap-southeast-2.on.aws",
  AWS_REGION: "ap-southeast-2",
  LOCATION_API_KEY: "",
  LOCATION_MAP_STYLE: "Standard", // Standard | Monochrome | Hybrid | Satellite
  CLAIM_TTL_MINUTES: 0, // Time limit disabled for coordinator-managed dispatches
  POLL_SECONDS: 8
};
