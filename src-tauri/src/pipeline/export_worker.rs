use crate::models::{CosmeticItem, ModelExportProgressEvent, ResolvedModelResult};
use crate::pipeline::build_detector::DetectedBuild;
use crate::pipeline::config_adapter::PublishedParserConfig;
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::model_resolver::ModelResolver;
use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot, Semaphore};

type ProgressCallback = Arc<dyn Fn(ModelExportProgressEvent) + Send + Sync>;

struct ExportJob {
    job_id: String,
    cosmetic: CosmeticItem,
    detected_build: DetectedBuild,
    parser_config: PublishedParserConfig,
    variant_tags: Vec<String>,
    dedup_key: String,
    reply: Option<oneshot::Sender<ResolvedModelResult>>,
}

#[derive(Debug, Clone)]
pub struct ExportWorkerMetrics {
    pub queued: usize,
    pub active: usize,
    pub max_concurrency: usize,
}

/// Non-blocking asynchronous export worker with bounded queue, concurrency limit,
/// in-flight deduplication, and real-time progress notifications.
/// Never blocks the UI thread.
pub struct ExportWorker {
    tx: mpsc::Sender<ExportJob>,
    in_flight: Arc<Mutex<HashSet<String>>>,
    queued_count: Arc<AtomicUsize>,
    active_count: Arc<AtomicUsize>,
    max_concurrency: usize,
}

impl ExportWorker {
    pub fn spawn(
        resolver: Arc<ModelResolver>,
        max_concurrency: usize,
        queue_capacity: usize,
        logger: PipelineLogger,
        on_progress: Option<ProgressCallback>,
    ) -> Self {
        let concurrency = max_concurrency.clamp(1, 8);
        let (tx, mut rx) = mpsc::channel::<ExportJob>(queue_capacity.max(8));
        let in_flight = Arc::new(Mutex::new(HashSet::<String>::new()));
        let queued_count = Arc::new(AtomicUsize::new(0));
        let active_count = Arc::new(AtomicUsize::new(0));
        let semaphore = Arc::new(Semaphore::new(concurrency));

        let in_flight_bg = Arc::clone(&in_flight);
        let queued_bg = Arc::clone(&queued_count);
        let active_bg = Arc::clone(&active_count);

        tokio::spawn(async move {
            while let Some(job) = rx.recv().await {
                let permit = match Arc::clone(&semaphore).acquire_owned().await {
                    Ok(p) => p,
                    Err(_) => break,
                };
                queued_bg.fetch_sub(1, Ordering::SeqCst);
                let active_now = active_bg.fetch_add(1, Ordering::SeqCst) + 1;
                let queued_now = queued_bg.load(Ordering::SeqCst);

                let resolver_task = Arc::clone(&resolver);
                let in_flight_task = Arc::clone(&in_flight_bg);
                let active_task = Arc::clone(&active_bg);
                let queued_task = Arc::clone(&queued_bg);
                let logger_task = logger.clone();
                let progress_task = on_progress.clone();

                tokio::spawn(async move {
                    let _permit = permit;
                    let asset_path = job
                        .cosmetic
                        .mesh_asset_path
                        .clone()
                        .unwrap_or_default();

                    if let Some(ref cb) = progress_task {
                        cb(ModelExportProgressEvent {
                            job_id: job.job_id.clone(),
                            cosmetic_id: job.cosmetic.id.clone(),
                            build: job.detected_build.build.clone(),
                            asset_path: asset_path.clone(),
                            status: "exporting".to_string(),
                            attempt: 1,
                            max_attempts: 3,
                            queued_count: queued_now,
                            active_count: active_now,
                            gltf_path: None,
                            reason: None,
                        });
                    }

                    let cosmetic_clone = job.cosmetic.clone();
                    let build_clone = job.detected_build.clone();
                    let config_clone = job.parser_config.clone();
                    let variants_clone = job.variant_tags.clone();

                    let resolved = tokio::task::spawn_blocking(move || {
                        resolver_task.resolve_cosmetic_with_variants(
                            &cosmetic_clone,
                            Some(&build_clone),
                            Some(&config_clone),
                            true,
                            &variants_clone,
                        )
                    })
                    .await
                    .unwrap_or_else(|e| {
                        let msg = format!("export worker task panicked: {}", e);
                        logger_task.error(
                            "export_worker_panic",
                            Some(&job.detected_build.build),
                            Some("export_worker"),
                            Some(&asset_path),
                            Some(&msg),
                        );
                        ResolvedModelResult {
                            cosmetic_id: job.cosmetic.id.clone(),
                            build: Some(job.detected_build.build.clone()),
                            origin: "unavailable".to_string(),
                            tier: 0,
                            model_path: None,
                            asset_path: Some(asset_path.clone()),
                            stale: false,
                            is_external: false,
                            modelable: true,
                            fallback_reason: Some(msg),
                            export_queued: false,
                        }
                    });

                    let active_after = active_task.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
                    let queued_after = queued_task.load(Ordering::SeqCst);

                    if let Ok(mut guard) = in_flight_task.lock() {
                        guard.remove(&job.dedup_key);
                    }

                    if let Some(ref cb) = progress_task {
                        let ok = resolved.model_path.is_some() && !resolved.is_external;
                        cb(ModelExportProgressEvent {
                            job_id: job.job_id.clone(),
                            cosmetic_id: job.cosmetic.id.clone(),
                            build: job.detected_build.build.clone(),
                            asset_path,
                            status: if ok {
                                "completed".to_string()
                            } else {
                                "failed".to_string()
                            },
                            attempt: 1,
                            max_attempts: 3,
                            queued_count: queued_after,
                            active_count: active_after,
                            gltf_path: resolved.model_path.clone(),
                            reason: resolved.fallback_reason.clone(),
                        });
                    }

                    if let Some(reply) = job.reply {
                        let _ = reply.send(resolved);
                    }
                });
            }
        });

        Self {
            tx,
            in_flight,
            queued_count,
            active_count,
            max_concurrency: concurrency,
        }
    }

    pub fn metrics(&self) -> ExportWorkerMetrics {
        ExportWorkerMetrics {
            queued: self.queued_count.load(Ordering::SeqCst),
            active: self.active_count.load(Ordering::SeqCst),
            max_concurrency: self.max_concurrency,
        }
    }

    /// Enqueues an asynchronous background glTF export job without blocking the caller.
    /// Returns `Ok(true)` if queued, `Ok(false)` if already in flight (deduplicated).
    pub fn enqueue_background(
        &self,
        cosmetic: CosmeticItem,
        detected_build: DetectedBuild,
        parser_config: PublishedParserConfig,
    ) -> Result<bool, String> {
        self.enqueue_background_with_variants(cosmetic, detected_build, parser_config, Vec::new())
    }

    pub fn enqueue_background_with_variants(
        &self,
        cosmetic: CosmeticItem,
        detected_build: DetectedBuild,
        parser_config: PublishedParserConfig,
        variant_tags: Vec<String>,
    ) -> Result<bool, String> {
        let norm_variants = crate::pipeline::model_resolver::normalize_variant_tags(&variant_tags);
        let dedup_key = format!(
            "{}:{}:{}",
            detected_build.build,
            cosmetic
                .mesh_asset_path
                .as_deref()
                .unwrap_or(&cosmetic.id)
                .to_ascii_lowercase(),
            norm_variants
                .iter()
                .map(|v| v.to_ascii_lowercase())
                .collect::<Vec<_>>()
                .join(",")
        );
        {
            let mut guard = self.in_flight.lock().map_err(|e| e.to_string())?;
            if !guard.insert(dedup_key.clone()) {
                return Ok(false);
            }
        }

        let job = ExportJob {
            job_id: uuid::Uuid::new_v4().to_string(),
            cosmetic,
            detected_build,
            parser_config,
            variant_tags: norm_variants,
            dedup_key: dedup_key.clone(),
            reply: None,
        };

        self.queued_count.fetch_add(1, Ordering::SeqCst);
        if let Err(err) = self.tx.try_send(job) {
            self.queued_count.fetch_sub(1, Ordering::SeqCst);
            if let Ok(mut guard) = self.in_flight.lock() {
                guard.remove(&dedup_key);
            }
            return Err(format!("export worker queue rejected job: {}", err));
        }
        Ok(true)
    }

    /// Enqueues an export job on the bounded worker pool and awaits completion asynchronously
    /// without blocking the calling runtime or UI thread.
    pub async fn submit_and_await(
        &self,
        cosmetic: CosmeticItem,
        detected_build: DetectedBuild,
        parser_config: PublishedParserConfig,
    ) -> Result<ResolvedModelResult, String> {
        let dedup_key = format!(
            "{}:{}:{}",
            detected_build.build,
            cosmetic
                .mesh_asset_path
                .as_deref()
                .unwrap_or(&cosmetic.id)
                .to_ascii_lowercase(),
            uuid::Uuid::new_v4()
        );
        let (reply_tx, reply_rx) = oneshot::channel();
        let job = ExportJob {
            job_id: uuid::Uuid::new_v4().to_string(),
            cosmetic,
            detected_build,
            parser_config,
            variant_tags: Vec::new(),
            dedup_key,
            reply: Some(reply_tx),
        };
        self.queued_count.fetch_add(1, Ordering::SeqCst);
        if let Err(err) = self.tx.send(job).await {
            self.queued_count.fetch_sub(1, Ordering::SeqCst);
            return Err(format!("export worker channel closed: {}", err));
        }
        reply_rx
            .await
            .map_err(|_| "export worker dropped reply channel".to_string())
    }
}
