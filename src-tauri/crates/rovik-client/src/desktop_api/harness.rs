//! Project verification routed through the chat's trusted execution owner.

use super::{encode_result, DesktopRequest, DesktopResult};
use crate::desktop_backend::DesktopBackend;
use rovik_protocol::{
    harness::{Operation, VerifiedPlanLimits},
    Request, Response,
};
use serde::{Deserialize, Serialize};

/// Explicitly selected execution context; project paths never select a host.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutionHost {
    /// Project settings on this desktop's execution backend.
    Local,
    /// The current owner of the selected chat, locally or on a cloud host.
    Chat,
}

/// A project settings or chat request from the native IDE client.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessRequest {
    /// Selected local project, used only when execution is local.
    pub root: String,
    /// Explicit user-visible execution context.
    pub execution_host: ExecutionHost,
    /// The owning chat selects its actual local or cloud execution host.
    #[serde(default)]
    pub dialog_id: Option<String>,
    /// Trusted management action; the worker broker never exposes this route.
    pub request: Operation,
}

impl HarnessRequest {
    pub(crate) async fn dispatch(
        mut self,
        backend: &DesktopBackend,
        session: Option<&std::sync::Arc<crate::desktop_session::Session>>,
    ) -> DesktopResult {
        self.request
            .check_chat(self.selected_chat().map_err(serde_json::Value::String)?)
            .map_err(serde_json::Value::String)?;
        if let Operation::BeginPlanPreparation { limits, .. } = &mut self.request {
            let config = backend.core.paths.config_dir.clone();
            let root = self.root.clone();
            *limits = super::blocking(move || project_plan_limits(&config, &root))
                .await
                .map_err(serde_json::Value::String)?;
        }
        // Serialize application ownership with project opens/closures in every window.
        // A saved-buffer assertion from one window cannot authorize overwriting another's editor.
        let applying = matches!(
            self.request,
            Operation::ApplyApplication { .. } | Operation::RecoverApplication { .. }
        );
        let _project_turn = if applying {
            Some(backend.project_changes.lock().await)
        } else {
            None
        };
        if applying {
            let owner = session.ok_or_else(|| {
                serde_json::Value::String(
                    "Reconnect the IDE session before applying reviewed changes.".into(),
                )
            })?;
            if owner.is_closed() {
                return Err(serde_json::Value::String(
                    "The IDE session ended before application.".into(),
                ));
            }
            let root = std::path::PathBuf::from(&self.root);
            let lookup = root.clone();
            let id = backend
                .core
                .db
                .read(move |db| rovik_core::chat_db::projects::opened_project_at(db, &lookup))
                .await
                .map_err(serde_json::Value::String)?
                .ok_or_else(|| {
                    serde_json::Value::String(
                        "Open this registered project before applying reviewed changes.".into(),
                    )
                })?;
            if let Some(other) = backend
                .remote
                .project_open_elsewhere(owner.id(), &id, Some(&root))
            {
                return Err(serde_json::Value::String(format!("{} is open in another window. Save its buffers and close it there before applying changes.",other.display())));
            }
        }
        if let Some(dialog_id) = self.selected_chat().map_err(serde_json::Value::String)? {
            return match backend
                .dispatch(Request::Harness {
                    dialog_id: dialog_id.to_string(),
                    root: Some(self.root),
                    source: None,
                    operation: self.request,
                })
                .await
            {
                Ok(Response::Harness(value)) => Ok(value),
                Ok(_) => Err(serde_json::Value::String(
                    "The host returned an unexpected verification reply".into(),
                )),
                Err(error) => Err(serde_json::Value::String(error.message)),
            };
        }
        let root = std::path::PathBuf::from(self.root);
        let lookup = root.clone();
        let project_id = backend
            .core
            .db
            .read(move |db| rovik_core::chat_db::projects::opened_project_at(db, &lookup))
            .await
            .map_err(serde_json::Value::String)?
            .ok_or_else(|| {
                serde_json::Value::String(
                    "Open this project in the IDE before configuring verification".into(),
                )
            })?;
        encode_result(
            rovik_core::harness::ide::execute(
                backend.core.paths.data_dir.join("harness"),
                root,
                project_id,
                self.request,
            )
            .await
            .map_err(|error| error.to_string()),
        )
    }

    fn selected_chat(&self) -> Result<Option<&str>, String> {
        match (self.execution_host, self.dialog_id.as_deref()) {
            (ExecutionHost::Local, None) => Ok(None),
            (ExecutionHost::Chat, Some(id)) if !id.trim().is_empty() => Ok(Some(id)),
            (ExecutionHost::Chat, _) => Err("Select a chat to choose its execution host".into()),
            (ExecutionHost::Local, Some(_)) => {
                Err("Local project verification cannot also select a chat execution host".into())
            }
        }
    }
}

fn project_plan_limits(
    config: &std::path::Path,
    root: &str,
) -> Result<Option<VerifiedPlanLimits>, String> {
    let settings = rovik_core::project_profile::read_project_settings(config, root)?;
    settings
        .get("verifiedPlanLimits")
        .map(|limits| {
            serde_json::from_value(limits.clone())
                .map_err(|error| format!("Review the saved verified plan limits: {error}"))
        })
        .transpose()
}

impl From<HarnessRequest> for DesktopRequest {
    fn from(request: HarnessRequest) -> Self {
        Self::Harness(Box::new(request))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_selected_projects_saved_limits_are_forwarded_to_the_execution_host() {
        let config = tempfile::tempdir().unwrap();
        let root = "/one";
        let limits = VerifiedPlanLimits {
            context_bytes: 131072,
            cost_microunits: 0,
        };
        let save = |value| {
            rovik_core::project_profile::save_project_settings(config.path(), root.into(), value)
        };
        assert_eq!(project_plan_limits(config.path(), root).unwrap(), None);
        save(serde_json::json!({"verifiedPlanLimits":limits,"memory":false})).unwrap();
        assert_eq!(
            project_plan_limits(config.path(), root).unwrap(),
            Some(limits)
        );
        assert_eq!(project_plan_limits(config.path(), "/two").unwrap(), None);
        save(serde_json::json!({"verifiedPlanLimits":{"contextBytes":131072}})).unwrap();
        assert!(project_plan_limits(config.path(), root).is_err());
        std::fs::write(config.path().join("project-settings.json"), b"{").unwrap();
        assert!(project_plan_limits(config.path(), root).is_err());
        assert!(save(serde_json::json!({"memory":true})).is_err());
    }

    #[test]
    fn the_webview_cannot_supply_source_or_state_authority() {
        let request = serde_json::json!({
            "root":"/project", "executionHost":"local", "dialogId":null,
            "request":{"action":"inspect"}
        });
        assert!(serde_json::from_value::<HarnessRequest>(request.clone()).is_ok());
        for field in ["source", "projectId", "stateRoot"] {
            let mut forged = request.clone();
            forged[field] = serde_json::json!("worker-controlled");
            assert!(serde_json::from_value::<HarnessRequest>(forged).is_err());
        }
    }

    #[test]
    fn execution_context_cannot_silently_fall_back_to_the_local_project() {
        let mut request = HarnessRequest {
            root: "/project".into(),
            execution_host: ExecutionHost::Chat,
            dialog_id: None,
            request: Operation::Inspect { untracked: vec![] },
        };
        assert!(request.selected_chat().is_err());
        request.dialog_id = Some("remote-chat".into());
        assert_eq!(request.selected_chat().unwrap(), Some("remote-chat"));
        request.execution_host = ExecutionHost::Local;
        assert!(request.selected_chat().is_err());
        request.dialog_id = None;
        assert_eq!(request.selected_chat().unwrap(), None);
    }
}
