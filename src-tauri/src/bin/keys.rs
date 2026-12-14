use fortnite_cosmetics_explorer_lib::database::{Database, SqliteQuarantineStore};
use fortnite_cosmetics_explorer_lib::pipeline::cue4parse_bridge::ProcessCue4ParseBackend;
use fortnite_cosmetics_explorer_lib::pipeline::env_config::PipelineEnvConfig;
use fortnite_cosmetics_explorer_lib::pipeline::http_client::{
    HttpResponseData, HttpTransport, HttpTransportError, ReqwestTransport,
};
use fortnite_cosmetics_explorer_lib::pipeline::logger::PipelineLogger;
use fortnite_cosmetics_explorer_lib::pipeline::quarantine::ProviderQuarantine;
use fortnite_cosmetics_explorer_lib::pipeline::watcher::{
    OrchestratorOptions, PipelineOrchestrator, UpdateWatcher,
};
use fortnite_cosmetics_explorer_lib::pipeline::PipelineExitCode;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone)]
struct SharedReqwestTransport(Arc<ReqwestTransport>);

impl HttpTransport for SharedReqwestTransport {
    fn get_bytes<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(String, String)],
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<HttpResponseData, HttpTransportError>> + Send + 'a>>
    {
        self.0.get_bytes(url, headers, timeout)
    }
}

fn print_usage() {
    eprintln!(
        "Usage:
  keys resolve [--force] [--no-inventory] [--no-enrich]
  keys status
  keys watch [--once]
  keys verify --build <XX.YY> [--cosmetic <ID>]

Exit codes:
  0  ok
  10 no build detected
  11 no provider available
  12 invalid key
  13 incoherent mappings
  14 publish failure
  15 no model asset"
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        print_usage();
        std::process::exit(0);
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed creating tokio runtime");

    let exit_code = rt.block_on(run_cli(args));
    std::process::exit(exit_code);
}

async fn run_cli(args: Vec<String>) -> i32 {
    let env = PipelineEnvConfig::from_env();
    let logger = PipelineLogger::new(env.log_level, env.log_file.clone());

    let db = match Database::open(&env.db_path) {
        Ok(d) => Arc::new(d),
        Err(err) => {
            logger.error(
                "cli_db_open_failed",
                None,
                None,
                Some(&env.db_path.to_string_lossy()),
                Some(&err),
            );
            return PipelineExitCode::PublishFailure.code();
        }
    };

    let transport = match ReqwestTransport::new() {
        Ok(t) => SharedReqwestTransport(Arc::new(t)),
        Err(err) => {
            logger.error("cli_http_init_failed", None, None, None, Some(&err));
            return PipelineExitCode::NoProvider.code();
        }
    };

    let quarantine = Arc::new(
        ProviderQuarantine::new(logger.clone())
            .with_store(Box::new(SqliteQuarantineStore::new(Arc::clone(&db)))),
    );
    let backend = Arc::new(ProcessCue4ParseBackend::new(
        env.cue4parse_bridge_path.clone(),
    ));

    let mut options = OrchestratorOptions::from_env(&env);
    let subcmd = args[0].as_str();

    match subcmd {
        "resolve" => {
            let force = args.iter().any(|a| a == "--force");
            if args.iter().any(|a| a == "--no-inventory") {
                options.enumerate_inventory = false;
            }
            if args.iter().any(|a| a == "--no-enrich") {
                options.enrich_external_metadata = false;
            }
            let orchestrator = PipelineOrchestrator::new(
                env, options, transport, backend, db, quarantine, logger,
            );
            let outcome = orchestrator.run_cycle(force).await;
            if let Ok(json) = serde_json::to_string_pretty(&outcome) {
                println!("{}", json);
            }
            outcome.exit_code
        }
        "status" => {
            let orchestrator = PipelineOrchestrator::new(
                env, options, transport, backend, db, quarantine, logger,
            );
            let status = orchestrator.status();
            if let Ok(json) = serde_json::to_string_pretty(&status) {
                println!("{}", json);
            }
            if status.detected_build.is_none() {
                PipelineExitCode::NoBuild.code()
            } else {
                PipelineExitCode::Ok.code()
            }
        }
        "watch" => {
            let once = args.iter().any(|a| a == "--once");
            let debounce = env.debounce_duration();
            let orchestrator = Arc::new(PipelineOrchestrator::new(
                env,
                options,
                transport,
                backend,
                db,
                quarantine,
                logger.clone(),
            ));

            if once {
                let outcome = orchestrator.run_cycle(false).await;
                if let Ok(json) = serde_json::to_string_pretty(&outcome) {
                    println!("{}", json);
                }
                return outcome.exit_code;
            }

            let stop = Arc::new(AtomicBool::new(false));
            let stop_ctrlc = Arc::clone(&stop);
            tokio::spawn(async move {
                if tokio::signal::ctrl_c().await.is_ok() {
                    stop_ctrlc.store(true, Ordering::SeqCst);
                }
            });

            let watcher = UpdateWatcher::new(orchestrator, debounce, logger);
            watcher
                .run_until(stop, |outcome| {
                    if let Ok(line) = serde_json::to_string(outcome) {
                        println!("{}", line);
                    }
                })
                .await;
            PipelineExitCode::Ok.code()
        }
        "verify" => {
            let mut build_arg: Option<String> = None;
            let mut cosmetic_arg: Option<String> = None;
            let mut i = 1usize;
            while i < args.len() {
                match args[i].as_str() {
                    "--build" if i + 1 < args.len() => {
                        build_arg = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--cosmetic" if i + 1 < args.len() => {
                        cosmetic_arg = Some(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            let target_build = match build_arg {
                Some(b) => b,
                None => {
                    eprintln!("Error: `keys verify` requires `--build <XX.YY>`");
                    print_usage();
                    return PipelineExitCode::NoBuild.code();
                }
            };
            let orchestrator = PipelineOrchestrator::new(
                env, options, transport, backend, db, quarantine, logger,
            );
            let (code, message) =
                orchestrator.verify_build(&target_build, cosmetic_arg.as_deref());
            let out = serde_json::json!({
                "ok": code == PipelineExitCode::Ok,
                "exitCode": code.code(),
                "build": target_build,
                "message": message,
            });
            println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
            code.code()
        }
        other => {
            eprintln!("Unknown subcommand: '{}'", other);
            print_usage();
            PipelineExitCode::NoBuild.code()
        }
    }
}
