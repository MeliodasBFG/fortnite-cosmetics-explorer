use crate::pipeline::logger::PipelineLogger;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct HttpResponseData {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone)]
pub enum HttpTransportError {
    Timeout(String),
    Network(String),
}

impl std::fmt::Display for HttpTransportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Timeout(msg) => write!(f, "request timed out: {}", msg),
            Self::Network(msg) => write!(f, "network error: {}", msg),
        }
    }
}

/// Pluggable HTTP transport allowing deterministic offline fixture tests.
pub trait HttpTransport: Send + Sync {
    fn get_bytes<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(String, String)],
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<HttpResponseData, HttpTransportError>> + Send + 'a>>;
}

/// Production HTTP transport backed by `reqwest`.
pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .user_agent("FortniteCosmeticsExplorer/1.1 (UnattendedKeyPipeline)")
            .build()
            .map_err(|e| format!("failed to build reqwest client: {}", e))?;
        Ok(Self { client })
    }
}

impl HttpTransport for ReqwestTransport {
    fn get_bytes<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(String, String)],
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<HttpResponseData, HttpTransportError>> + Send + 'a>>
    {
        Box::pin(async move {
            let mut req = self.client.get(url).timeout(timeout);
            for (k, v) in headers {
                req = req.header(k.as_str(), v.as_str());
            }
            let resp = req.send().await.map_err(|e| {
                if e.is_timeout() {
                    HttpTransportError::Timeout(e.to_string())
                } else {
                    HttpTransportError::Network(e.to_string())
                }
            })?;
            let status = resp.status().as_u16();
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| {
                    if e.is_timeout() {
                        HttpTransportError::Timeout(e.to_string())
                    } else {
                        HttpTransportError::Network(e.to_string())
                    }
                })?
                .to_vec();
            Ok(HttpResponseData {
                status,
                body: bytes,
            })
        })
    }
}

#[derive(Debug, Clone)]
pub enum FetchError {
    QuarantineTriggered { status: u16, reason: String },
    HttpStatus { status: u16, reason: String },
    ExhaustedRetries { attempts: u32, last_error: String },
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::QuarantineTriggered { status, reason } => {
                write!(f, "provider returned HTTP {} ({})", status, reason)
            }
            Self::HttpStatus { status, reason } => {
                write!(f, "unexpected HTTP {} ({})", status, reason)
            }
            Self::ExhaustedRetries {
                attempts,
                last_error,
            } => write!(
                f,
                "request failed after {} attempts: {}",
                attempts, last_error
            ),
        }
    }
}

/// Computes backoff delay `base * 2^retry_index` (1s, 2s, 4s for base=1s) with ±30% jitter.
pub fn compute_backoff_with_jitter(base: Duration, retry_index: u32, jitter_unit: f64) -> Duration {
    let multiplier = 1u64.checked_shl(retry_index).unwrap_or(8);
    let nominal_ms = (base.as_millis() as f64) * (multiplier as f64);
    // Map jitter_unit in [0.0, 1.0] to [0.70, 1.30]
    let clamped = jitter_unit.clamp(0.0, 1.0);
    let factor = 0.70 + clamped * 0.60;
    let final_ms = (nominal_ms * factor).round().max(1.0) as u64;
    Duration::from_millis(final_ms)
}

fn random_unit_f64() -> f64 {
    let bytes = *uuid::Uuid::new_v4().as_bytes();
    let sample = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    (sample as f64) / (u32::MAX as f64)
}

/// Resilient HTTP client enforcing:
/// - Per-request timeout (default 10s via `FN_HTTP_TIMEOUT_MS`)
/// - 3 retries with exponential backoff 1s / 2s / 4s and ±30% jitter
/// - Immediate short-circuit on HTTP 429 / 403 for 15-minute provider quarantine
pub struct ResilientHttpClient<T: HttpTransport> {
    transport: T,
    timeout: Duration,
    max_retries: u32,
    base_backoff: Duration,
    logger: PipelineLogger,
}

impl<T: HttpTransport> ResilientHttpClient<T> {
    pub fn new(transport: T, timeout: Duration, logger: PipelineLogger) -> Self {
        Self {
            transport,
            timeout,
            max_retries: 3,
            base_backoff: Duration::from_secs(1),
            logger,
        }
    }

    pub fn with_base_backoff(mut self, base_backoff: Duration) -> Self {
        self.base_backoff = base_backoff;
        self
    }

    pub async fn get_bytes(
        &self,
        provider: &str,
        build: Option<&str>,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<Vec<u8>, FetchError> {
        let total_attempts = self.max_retries + 1;
        let mut last_error = String::new();

        for attempt in 0..total_attempts {
            match self.transport.get_bytes(url, headers, self.timeout).await {
                Ok(resp) => {
                    if (200..300).contains(&resp.status) {
                        return Ok(resp.body);
                    }
                    if resp.status == 429 || resp.status == 403 {
                        let reason = format!(
                            "HTTP {} received from {}; triggering 15-minute provider quarantine",
                            resp.status, url
                        );
                        self.logger.warn(
                            "http_quarantine_status",
                            build,
                            Some(provider),
                            None,
                            Some(&reason),
                        );
                        return Err(FetchError::QuarantineTriggered {
                            status: resp.status,
                            reason,
                        });
                    }
                    if resp.status >= 500 || resp.status == 408 {
                        last_error = format!("HTTP {} from {}", resp.status, url);
                    } else {
                        return Err(FetchError::HttpStatus {
                            status: resp.status,
                            reason: format!("non-retryable HTTP {} from {}", resp.status, url),
                        });
                    }
                }
                Err(err) => {
                    last_error = err.to_string();
                }
            }

            if attempt < self.max_retries {
                let delay =
                    compute_backoff_with_jitter(self.base_backoff, attempt, random_unit_f64());
                let msg = format!(
                    "attempt {}/{} failed ({}); retrying in {}ms",
                    attempt + 1,
                    total_attempts,
                    last_error,
                    delay.as_millis()
                );
                self.logger.warn(
                    "http_retry_scheduled",
                    build,
                    Some(provider),
                    None,
                    Some(&msg),
                );
                tokio::time::sleep(delay).await;
            }
        }

        Err(FetchError::ExhaustedRetries {
            attempts: total_attempts,
            last_error,
        })
    }

    pub async fn get_text(
        &self,
        provider: &str,
        build: Option<&str>,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<String, FetchError> {
        let bytes = self.get_bytes(provider, build, url, headers).await?;
        String::from_utf8(bytes).map_err(|e| FetchError::HttpStatus {
            status: 200,
            reason: format!("response body is not valid UTF-8: {}", e),
        })
    }
}
