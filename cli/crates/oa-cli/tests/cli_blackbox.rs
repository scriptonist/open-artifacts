use assert_cmd::Command;
use predicates::prelude::*;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[test]
fn missing_credentials_exits_with_code_3() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = dir.path().join("nonexistent-config.json");

    let mut cmd = Command::cargo_bin("oa").unwrap();
    cmd.env_remove("OA_API_URL")
        .env_remove("OA_API_KEY")
        .env("OA_CONFIG_PATH", &cfg)
        .arg("list")
        .assert()
        .code(3)
        .stderr(predicate::str::contains(
            "Missing Open Artifacts credentials",
        ));
}

#[tokio::test]
async fn login_via_key_stdin_and_whoami_json() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v1/auth/me"))
        .and(header("authorization", "Bearer oa_live_from_stdin"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "authenticated": true,
            "principal": {
                "userId": "usr_1",
                "email": "agent@example.com",
                "role": "owner",
                "kind": "api_key",
                "scopes": ["artifacts:read", "artifacts:write"]
            }
        })))
        .mount(&server)
        .await;

    let dir = tempfile::tempdir().unwrap();
    let cfg = dir.path().join("config.json");

    Command::cargo_bin("oa")
        .unwrap()
        .env_remove("OA_API_URL")
        .env_remove("OA_API_KEY")
        .env("OA_CONFIG_PATH", &cfg)
        .args(["login", "--url", &server.uri(), "--key-stdin", "--json"])
        .write_stdin("oa_live_from_stdin\n")
        .assert()
        .success()
        .stdout(predicate::str::contains("\"saved\": true"));

    Command::cargo_bin("oa")
        .unwrap()
        .env_remove("OA_API_URL")
        .env_remove("OA_API_KEY")
        .env("OA_CONFIG_PATH", &cfg)
        .args(["whoami", "--json"])
        .assert()
        .success()
        .stdout(predicate::str::contains("agent@example.com"));
}

#[tokio::test]
async fn push_from_stdin_and_compile_error_exit_code_5() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v1/artifacts"))
        .respond_with(ResponseTemplate::new(422).set_body_json(serde_json::json!({
            "error": "CompileError",
            "message": "Disallowed Node.js built-in import \"node:fs\"",
            "diagnostics": ["App.tsx:1: Disallowed Node.js built-in import \"node:fs\""]
        })))
        .mount(&server)
        .await;

    let dir = tempfile::tempdir().unwrap();
    let cfg = dir.path().join("config.json");

    Command::cargo_bin("oa")
        .unwrap()
        .env("OA_CONFIG_PATH", &cfg)
        .env("OA_API_URL", server.uri())
        .env("OA_API_KEY", "oa_live_test")
        .args([
            "push",
            "-",
            "--format",
            "react",
            "--title",
            "Bad React",
            "--json",
        ])
        .write_stdin("import fs from 'node:fs'; export default () => <div>{String(fs)}</div>;")
        .assert()
        .code(5)
        .stderr(predicate::str::contains("Disallowed Node.js built-in"));
}

#[test]
fn generates_shell_completions() {
    Command::cargo_bin("oa")
        .unwrap()
        .args(["completions", "bash"])
        .assert()
        .success()
        .stdout(predicate::str::contains("_oa()"));
}
