import { chmodSync, closeSync, mkdtempSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureDataDir, type HostConfig } from "./config.ts";
import { workerMigration } from "./worker-migration.ts";
import { rc3Migration } from "./rc3-migration.ts";
import { ozoHopsMigration } from "./ozo-hops-migration.ts";
import { ozoApprovalsMigration } from "./ozo-approvals-migration.ts";
import { timelineMigration } from "./timeline-migration.ts";
import { ozoAskMigration } from "./ozo-ask-migration.ts";
import { ozoChatMigration } from "./ozo-chat-migration.ts";
import { ozoProjectsMigration } from "./ozo-projects-migration.ts";
import { ozoUpdatesMigration } from "./ozo-updates-migration.ts";
import { ozoResumeMigration } from "./ozo-resume-migration.ts";
import { ozoCreativeMigration } from "./ozo-creative-migration.ts";
import { reviewMigration } from "./review-migration.ts";
import { monitoringMigration } from "./monitoring-store.ts";
import { viewerDeviceMigration } from "./viewer-devices.ts";
import { windowsSecurityMigration } from "./windows-security-store.ts";
import { sysMigration } from "./sys-store.ts";
import { agentParallelMigration, planDispatchMigration, planMigration } from "./plans-migration.ts";
import { companionCredentialMigration } from "./companion-credentials.ts";
import { companionWorkMigration } from "./companion-work.ts";
import { executionMigration, executionResearchMigration, importMigration, memorySharingMigration, workspaceMigration } from "./workspace-migration.ts";

export const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: "0001_init.sql",
    sql: `
      create table if not exists users (
        id text primary key,
        email text not null unique,
        password_hash text not null,
        role text not null check (role in ('operator', 'viewer')),
        created_at integer not null
      );
      create table if not exists sessions (
        id text primary key,
        user_id text not null references users(id),
        token_hash text not null unique,
        expires_at integer not null,
        created_at integer not null,
        user_agent text not null default ''
      );
      create table if not exists app_state (
        id integer primary key check (id = 1),
        revision integer not null,
        document text not null,
        updated_at integer not null
      );
      create table if not exists collectors (
        id text primary key,
        name text not null,
        platform text not null check (platform in ('windows', 'ubuntu')),
        inventory_id text not null default '',
        token_hash text not null unique,
        interval_sec integer not null,
        created_at integer not null,
        created_by text not null,
        last_heartbeat_at integer,
        revoked_at integer
      );
      create table if not exists telemetry (
        id integer primary key,
        collector_id text not null references collectors(id),
        received_at integer not null,
        collected_at integer not null,
        payload text not null
      );
      create index if not exists telemetry_collector_idx on telemetry (collector_id, received_at desc);
      create table if not exists audit_log (
        id integer primary key,
        at integer not null,
        actor text not null,
        action text not null,
        detail text not null
      );
    `,
  },
  {
    name: "0002_platform.sql",
    sql: `
      create table platform_modules (
        workspace text not null check (workspace = 'home'),
        module text not null,
        enabled integer not null check (enabled in (0, 1)),
        viewer_read integer not null check (viewer_read in (0, 1)),
        config_json text not null,
        primary key (workspace, module)
      ) strict;
      create table platform_adapter_flags (
        workspace text not null check (workspace = 'home'),
        adapter text not null,
        enabled integer not null check (enabled in (0, 1)),
        primary key (workspace, adapter)
      ) strict;
      create table platform_events (
        id text primary key,
        workspace text not null check (workspace = 'home'),
        type text not null,
        source text not null,
        severity text not null check (severity in ('info', 'warning', 'critical')),
        observed_at integer not null,
        received_at integer not null,
        correlation_id text not null,
        dedup_key text not null,
        payload_version integer not null check (payload_version = 1),
        payload text not null,
        unique (workspace, source, type, dedup_key)
      ) strict;
      create index platform_events_retention on platform_events (received_at, id);
      create table platform_notifications (
        id text primary key,
        workspace text not null check (workspace = 'home'),
        source text not null,
        subject text not null,
        severity text not null check (severity in ('info', 'warning', 'critical')),
        title text not null,
        message text not null,
        device_id text,
        integration_id text,
        project_id text,
        simulated integer not null check (simulated in (0, 1)),
        updated_at integer not null,
        occurrences integer not null default 1,
        unique (workspace, source, subject)
      ) strict;
      create index platform_notifications_recent on platform_notifications (workspace, updated_at desc, id desc);
      create table platform_inbox_state (
        notification_id text not null references platform_notifications(id) on delete cascade,
        user_id text not null references users(id),
        state text not null check (state in ('read', 'acknowledged', 'dismissed')),
        primary key (notification_id, user_id)
      ) strict;
      create table platform_approvals (
        id text primary key,
        workspace text not null check (workspace = 'home'),
        requester text not null references users(id),
        request_key text not null,
        action_json text not null,
        action_hash text not null,
        expires_at integer not null,
        created_at integer not null,
        status text not null check (status in ('pending', 'simulated', 'rejected', 'expired')),
        decided_by text references users(id),
        decided_at integer,
        unique (workspace, requester, request_key)
      ) strict;
      create index platform_approvals_retention on platform_approvals (created_at, id);
    `,
  },
  {
    name: "0003_ozo.sql",
    sql: `
      create table ozo_chats (
        id text primary key, workspace text not null check(workspace = 'home'),
        owner text not null references users(id), title text not null,
        model text not null, personality text not null, detail text not null,
        use_memory integer not null check(use_memory in (0,1)), updated_at integer not null
      ) strict;
      create index ozo_chats_owner on ozo_chats (workspace, owner, updated_at desc, id desc);
      create table ozo_turns (
        seq integer primary key, id text not null unique,
        chat_id text not null references ozo_chats(id) on delete cascade,
        request_key text not null, request_hash text not null, prompt text not null,
        retry_of text, reply text not null, reservation integer not null check(reservation >= 0),
        model text not null, model_digest text not null, personality text not null, personality_version integer not null,
        detail text not null, critical integer not null check(critical in (0,1)), memories text not null,
        status text not null check(status in ('pending','completed','cancelled','failed','interrupted')),
        created_at integer not null, unique(chat_id, request_key)
      ) strict;
      create index ozo_turns_chat on ozo_turns(chat_id, seq desc);
      create table ozo_preferences (
        owner text primary key references users(id),
        memory_enabled integer not null check(memory_enabled in (0,1))
      ) strict;
      create table ozo_memories (
        id text primary key, workspace text not null check(workspace = 'home'),
        owner text not null references users(id), text text not null, category text not null,
        updated_at integer not null, source_turn text references ozo_turns(id) on delete set null
      ) strict;
      create index ozo_memories_owner on ozo_memories(workspace,owner,updated_at desc,id desc);
      create table ozo_fence (
        singleton integer primary key check(singleton = 1),
        generation text not null, created_at integer not null
      ) strict;
    `,
  },
  {
    name: "0004_network.sql",
    sql: `
      create table network_policy (
        singleton integer primary key check(singleton = 1), settings text not null
      ) strict;
      create table network_reports (
        source text not null references collectors(id), report text not null,
        speed integer not null check(speed in (0,1)), received_at integer not null,
        primary key(source, report)
      ) strict;
      create index network_reports_rate on network_reports(source,speed,received_at desc);
      create index network_reports_time on network_reports(received_at);
      create table network_speed_runs (
        id text primary key, source text not null references collectors(id), target text not null,
        started integer not null, expires integer not null, bytes integer not null check(bytes>0),
        reported integer not null default 0 check(reported in (0,1))
      ) strict;
      create table network_samples (
        id text primary key, source text not null references collectors(id), target text not null,
        kind text not null, status text not null, at integer not null, received_at integer not null,
        payload text not null
      ) strict;
      create index network_samples_time on network_samples(at desc);
      create index network_samples_path on network_samples(source,target,kind,at desc);
      create table network_hourly (
        source text not null references collectors(id), target text not null, kind text not null, method text not null,
        hour integer not null, samples integer not null, failures integer not null, unavailable integer not null,
        sent integer not null, received integer not null,
        lat_sum real not null, lat_count integer not null, jitter_sum real not null, jitter_pairs integer not null,
        primary key(source,target,kind,method,hour)
      ) strict;
      create index network_hourly_time on network_hourly(hour desc);
      create table network_outages (
        source text not null references collectors(id), target text not null, kind text not null,
        started integer not null, ended integer,
        primary key(source,target,kind,started)
      ) strict;
      create unique index network_open_outage on network_outages(source,target,kind) where ended is null;
      create index network_outages_time on network_outages(started desc);
    `,
  },
  {
    name: "0005_hardware.sql",
    sql: `
      create table hardware_samples (
        collector text not null references collectors(id), id text not null, at integer not null,
        received integer not null, payload text not null, primary key(collector,id)
      ) strict, without rowid;
      create table hardware_hourly (
        collector text not null references collectors(id), resource text not null, metric text not null,
        source text not null, boot text not null, hour integer not null, n integer not null,
        total real not null, maximum real not null,
        primary key(collector,resource,metric,source,boot,hour)
      ) strict, without rowid;
    `,
  },
  {
    // Additive over 0005. Rows written by the draft schema are kept under identity epoch 0, which
    // means "continuity unverified", and are never compared with later epochs.
    name: "0006_hardware_epochs.sql",
    sql: `
      -- Raw detail becomes a rowid table appended in time order, so pages stay full instead of
      -- fragmenting on random report ids. New rows keep their JSON deflated in packed (payload stays
      -- empty). Draft rows keep their payload text.
      create table hardware_samples_next (
        seq integer primary key, collector text not null references collectors(id), id text not null,
        at integer not null, received integer not null, payload text not null,
        size integer not null, packed blob
      ) strict;
      insert into hardware_samples_next(collector,id,at,received,payload,size,packed)
        select collector,id,at,received,payload,length(cast(payload as blob)) + 128,null
        from hardware_samples order by at;
      drop table hardware_samples;
      alter table hardware_samples_next rename to hardware_samples;
      create unique index hardware_samples_id on hardware_samples(collector, id);
      create index hardware_samples_collector_at on hardware_samples(collector, at desc);
      create index hardware_samples_at on hardware_samples(at);

      -- Rollups are keyed by (collector, metric, hour, ...) so history range queries read the primary
      -- key directly and no secondary index duplicates the composite key.
      create table hardware_rollup (
        collector text not null references collectors(id), metric text not null, hour integer not null,
        resource text not null, source text not null, epoch integer not null, boot text not null,
        n integer not null, missing integer not null,
        total real not null, minimum real, maximum real not null,
        primary key(collector,metric,hour,resource,source,epoch,boot)
      ) strict, without rowid;
      insert into hardware_rollup
        select collector,metric,hour,resource,source,0,boot,n,0,total,null,maximum from hardware_hourly;
      drop table hardware_hourly;
      alter table hardware_rollup rename to hardware_hourly;

      create table hardware_state (
        collector text primary key references collectors(id), at integer not null, received integer not null,
        boot text not null, run text not null, cadence integer not null,
        cap_cut integer not null default 0
      ) strict, without rowid;
      create table hardware_buckets (
        collector text not null references collectors(id), hour integer not null,
        samples integer not null, covered integer not null, gaps integer not null,
        restarts integer not null, boots integer not null,
        primary key(collector,hour)
      ) strict, without rowid;
      create table hardware_epochs (
        collector text not null references collectors(id), resource text not null, epoch integer not null,
        basis text not null, capacity integer, started integer not null, seen integer not null default 0,
        primary key(collector,resource,epoch)
      ) strict, without rowid;
      create table hardware_events (
        collector text not null references collectors(id), at integer not null, kind text not null,
        resource text not null, until integer not null, epoch integer not null,
        primary key(collector,at,kind,resource)
      ) strict, without rowid;
      create index hardware_events_at on hardware_events(at);
      create table hardware_meta (
        id integer primary key check (id = 1), raw_count integer not null, raw_bytes integer not null,
        hourly_rows integer not null, maintained integer not null
      ) strict;
      insert into hardware_meta
        select 1, (select count(*) from hardware_samples),
               (select coalesce(sum(size),0) from hardware_samples),
               (select count(*) from hardware_hourly), 0;
    `,
  },
  {
    // Local AI runtime management. Additive. Gates default closed. Nothing here contacts a runtime.
    name: "0007_local_ai.sql",
    sql: `
      create table ai_runtimes (
        id text primary key, kind text not null, label text not null, endpoint text not null,
        enabled integer not null check (enabled in (0,1)), created_at integer not null
      ) strict;
      create table ai_gates (
        gate text primary key check (gate in ('inspect','models','inference')),
        enabled integer not null check (enabled in (0,1)), changed_at integer not null, changed_by text not null
      ) strict;
      insert into ai_gates values ('inspect',0,0,'default'),('models',0,0,'default'),('inference',0,0,'default');
      create table ai_snapshots (
        seq integer primary key, runtime text not null, at integer not null, payload text not null
      ) strict;
      create index ai_snapshots_runtime on ai_snapshots(runtime, at desc);
      create table ai_events (
        seq integer primary key, runtime text not null, at integer not null, kind text not null,
        model text not null, detail text not null
      ) strict;
      create index ai_events_at on ai_events(at);
      create table ai_perf (
        seq integer primary key, runtime text not null, model text not null, at integer not null,
        eval_tokens integer not null, eval_ns integer not null, prompt_tokens integer not null,
        prompt_ns integer not null, load_ns integer not null
      ) strict;
      create index ai_perf_at on ai_perf(at);
    `,
  },
  {
    // Agent orchestration. Additive. Every gate defaults closed and nothing here starts real work.
    name: "0008_agents.sql",
    sql: `
      create table agent_gates (
        gate text primary key check (gate in ('register','schedule','execute')),
        enabled integer not null check (enabled in (0,1)), changed_at integer not null, changed_by text not null
      ) strict;
      insert into agent_gates values ('register',0,0,'default'),('schedule',0,0,'default'),('execute',0,0,'default');
      create table agent_control (
        key text primary key check (key in ('global_stop','mode')),
        value text not null, changed_at integer not null, changed_by text not null, reason text not null
      ) strict;
      insert into agent_control values ('global_stop','0',0,'default',''),('mode','balanced',0,'default','');
      create table agents (
        id text primary key, template_id text not null, name text not null,
        status text not null check (status in ('active','paused','retired')),
        policy text not null, created_at integer not null, created_by text not null
      ) strict;
      create table agent_budgets (
        id text not null, dimension text not null check (dimension in ('tokens','api_usd_micro','runtime_seconds')),
        limit_amount integer not null check (limit_amount >= 0),
        reserved integer not null default 0 check (reserved >= 0),
        spent integer not null default 0 check (spent >= 0),
        updated_at integer not null,
        primary key (id, dimension),
        check (reserved + spent <= limit_amount)
      ) strict;
      create table agent_tasks (
        id text primary key, agent_id text not null references agents(id), title text not null, input text not null,
        kind text not null, priority integer not null check (priority between 0 and 9),
        state text not null check (state in ('queued','blocked','awaiting_approval','running','succeeded','failed','timed_out','cancelled')),
        state_note text not null default '', attempt integer not null default 0, max_attempts integer not null,
        base_delay_ms integer not null, timeout_ms integer not null, run_after integer not null,
        budget_id text not null, budget_request text not null, route text not null,
        started_at integer, finished_at integer, lease_until integer,
        created_at integer not null, created_by text not null
      ) strict;
      create index agent_tasks_state on agent_tasks(state, priority desc, run_after);
      create table agent_task_deps (
        task_id text not null references agent_tasks(id) on delete cascade, depends_on text not null,
        primary key (task_id, depends_on)
      ) strict;
      create table agent_reservations (
        task_id text not null references agent_tasks(id) on delete cascade, budget_id text not null, dimension text not null,
        amount integer not null check (amount >= 0), state text not null check (state in ('held','settled','released')),
        primary key (task_id, budget_id, dimension)
      ) strict;
      create table agent_approvals (
        id text primary key, task_id text not null references agent_tasks(id) on delete cascade, action text not null,
        digest text not null, state text not null check (state in ('pending','granted','denied','used','expired')),
        created_at integer not null, expires_at integer not null, decided_by text, decided_at integer
      ) strict;
      create table agent_events (
        seq integer primary key, task_id text not null, at integer not null, kind text not null, detail text not null
      ) strict;
      create index agent_events_task on agent_events(task_id, seq);
      create table agent_runs (
        id text primary key, task_id text not null references agent_tasks(id) on delete cascade, attempt integer not null,
        provider_id text not null, model_id text not null, locality text not null check (locality in ('local','cloud','fixture')),
        started_at integer not null, finished_at integer not null, outcome text not null,
        tokens integer, api_usd_micro integer, electricity_usd_micro integer, hardware_usd_micro integer,
        energy_wh_milli integer, local_seconds integer, cost_basis text not null,
        output text not null, review text not null default 'pending' check (review in ('pending','accepted','rejected')),
        review_note text not null default '', reviewed_by text, human_corrections integer not null default 0, eval_set text
      ) strict;
      create index agent_runs_task on agent_runs(task_id);
      create table agent_providers (id text primary key, payload text not null, updated_at integer not null, updated_by text not null) strict;
      create table agent_roles (role text primary key, payload text not null, updated_at integer not null, updated_by text not null) strict;
      create table agent_handovers (
        id text primary key, task_id text not null, target text not null, digest text not null, created_at integer not null,
        created_by text not null, report_digest text, report text
      ) strict;
    `,
  },
  {
    // Business workspaces and integration scoping. Additive. Every integration starts disabled. No network access.
    name: "0009_business.sql",
    sql: `
      create table business_workspaces (
        id text primary key, name text not null, created_at integer not null, archived integer not null default 0 check (archived in (0,1))
      ) strict;
      insert into business_workspaces values
        ('rdh','RDH Coaching',0,0),('build-ai-here','Build AI Here',0,0),('tolra','Tolra ERP',0,0),
        ('jnr','JNR Engineering',0,0),('marpet','Marpet Fabrications',0,0),('clients','Client websites',0,0);
      create table business_integrations (
        workspace_id text not null references business_workspaces(id), adapter text not null,
        enabled integer not null default 0 check (enabled in (0,1)), scopes text not null default '[]',
        changed_at integer not null, changed_by text not null,
        primary key (workspace_id, adapter)
      ) strict;
      create table business_audit (
        seq integer primary key, at integer not null, workspace_id text not null, adapter text not null,
        actor text not null, action text not null, outcome text not null, detail text not null
      ) strict;
      create index business_audit_ws on business_audit(workspace_id, seq);
    `,
  },
  {
    // Resilience: backup inventory, incidents, rotation records and the Wake on LAN gate. Additive. Nothing here acts on the outside.
    name: "0010_resilience.sql",
    sql: `
      create table resilience_backups (
        id text primary key, at integer not null, bytes integer not null, sha256 text not null, encrypted integer not null check (encrypted in (0,1)),
        file text not null, created_by text not null, verified_at integer, verify_ok integer, verify_note text not null default '',
        rehearsed_at integer, rehearsal_ok integer, rehearsal_note text not null default ''
      ) strict;
      create table resilience_incidents (
        id text primary key, opened_at integer not null, title text not null, severity text not null check (severity in ('low','medium','high','critical')),
        state text not null check (state in ('open','acknowledged','resolved')), detail text not null, opened_by text not null
      ) strict;
      create table resilience_incident_events (
        seq integer primary key, incident_id text not null references resilience_incidents(id) on delete cascade, at integer not null, actor text not null, event text not null, note text not null
      ) strict;
      create table resilience_rotations (seq integer primary key, kind text not null, at integer not null, recorded_by text not null) strict;
      create table resilience_gates (
        gate text primary key check (gate in ('wake_on_lan')), enabled integer not null check (enabled in (0,1)), changed_at integer not null, changed_by text not null
      ) strict;
      insert into resilience_gates values ('wake_on_lan',0,0,'default');
    `,
  },
  {
    // Commissioning records. Additive. A record is the owner's decision and enables nothing by itself.
    name: "0011_commissioning.sql",
    sql: `
      create table commissioning_records (
        capability text not null, kind text not null check (kind in ('prerequisite','approval')), ref text not null,
        at integer not null, by text not null, primary key (capability, kind, ref)
      ) strict;
    `,
  },
  {
    // Live read-only business integrations. Additive. Nothing is connected by default and no credential is stored here.
    name: "0012_business_live.sql",
    sql: `
      create table business_live (
        workspace_id text not null references business_workspaces(id), adapter text not null, config text not null,
        connected_at integer not null, connected_by text not null, approved_at integer, approved_by text,
        last_refresh_at integer, last_status text not null default '',
        primary key (workspace_id, adapter)
      ) strict;
      create table business_snapshots (
        workspace_id text not null, adapter text not null, kind text not null, fetched_at integer not null, rows text not null, notes text not null,
        primary key (workspace_id, adapter, kind)
      ) strict;
    `,
  },
  {
    // Workflow task parameters and proposed actions. Additive. An action is a proposal the owner decides on; nothing here executes.
    name: "0013_workflows.sql",
    sql: `
      alter table agent_tasks add column params text not null default '{}';
      create table agent_actions (
        id text primary key, run_id text not null references agent_runs(id) on delete cascade, seq integer not null,
        priority integer not null check (priority between 1 and 3), title text not null, detail text not null, evidence text not null,
        effort text not null, state text not null default 'proposed' check (state in ('proposed','accepted','dismissed','done')),
        note text not null default '', updated_at integer not null, updated_by text
      ) strict;
      create index agent_actions_run on agent_actions(run_id, seq);
    `,
  },
  {
    // Commissioning sign-offs and evidence events. Additive. A sign-off is the owner's record and enables nothing.
    name: "0014_commissioning_sequence.sql",
    sql: `
      create table commissioning_signoffs (step text primary key, by text not null, at integer not null, note text not null) strict;
      create table commissioning_events (seq integer primary key, at integer not null, kind text not null, detail text not null) strict;
      create index commissioning_events_kind on commissioning_events(kind, at);
    `,
  },
  {
    // Personal workforce (agents v1.5): profiles, groups, conversations, isolated memory and schedule idempotency. Additive.
    name: "0015_workforce.sql",
    sql: `
      create table agent_groups (
        id text primary key, payload text not null, paused integer not null default 0 check (paused in (0,1)),
        created_at integer not null, updated_at integer not null, updated_by text not null
      ) strict;
      create table agent_profiles (
        agent_id text primary key references agents(id), version integer not null check (version >= 1), payload text not null,
        updated_at integer not null, updated_by text not null
      ) strict;
      create table agent_profile_versions (
        agent_id text not null references agents(id), version integer not null, payload text not null, at integer not null, by text not null,
        primary key (agent_id, version)
      ) strict;
      create table agent_messages (
        seq integer primary key, agent_id text not null references agents(id), role text not null check (role in ('owner','agent','notice')),
        content text not null, task_id text, run_id text, at integer not null
      ) strict;
      create index agent_messages_agent on agent_messages(agent_id, seq);
      create table agent_memories (
        id text primary key, agent_id text not null references agents(id), text text not null,
        state text not null check (state in ('active','proposed','rejected')), source text not null check (source in ('owner','agent')),
        run_id text, created_at integer not null, updated_at integer not null, updated_by text not null
      ) strict;
      create index agent_memories_agent on agent_memories(agent_id, state);
      create table agent_schedule_slots (
        agent_id text not null references agents(id), slot_at integer not null, task_id text not null, primary key (agent_id, slot_at)
      ) strict;
      alter table agent_runs add column profile_version integer;
    `,
  },
  // Desktop worker (agents v1.6): enrolled workers, fenced job leases, job logs and resume checkpoints. Additive.
  workerMigration,
  reviewMigration,
  workspaceMigration,
  executionMigration,
  executionResearchMigration,
  importMigration,
  memorySharingMigration,
  monitoringMigration,
  windowsSecurityMigration,
  agentParallelMigration,
  planMigration,
  planDispatchMigration,
  // Sys incidents, baselines, inventory and briefings (0029). 0028 is taken on another branch; 0034 is Qwen Ops.
  sysMigration,
  rc3Migration,
  // Viewer devices (0031): read-only display tokens for the desktop companion. 0032 is retired and 0034 is Qwen Ops.
  viewerDeviceMigration,
  // Ozo-led hops (0036). 0034 is Qwen Ops and 0035 the workforce audit, both on other branches.
  ozoHopsMigration,
  // Ozo project conversations (0037).
  ozoProjectsMigration,
  // Ozo progress updates and the morning briefing (0038).
  ozoUpdatesMigration,
  // Continuing a tool's real session on a follow-up (0039).
  ozoResumeMigration,
  // Creative hand-offs to the owner's video project (0042). 0040 and 0041 are on other branches.
  ozoCreativeMigration,
  // Interactive companion credentials and the host identity (0045). 0043 and 0044 are on another branch.
  companionCredentialMigration,
  // The companion work scope: a device may propose agent work and start it only after an exact approval (0046).
  companionWorkMigration,
  // Ozo approvals: the server's record of each proposal, used once, and the tasks an approved task proposal creates (0047).
  ozoApprovalsMigration,
  // Time machine indexes (0048): read-only range queries over existing records. No new storage.
  timelineMigration,
  // Ozo Ask (0049): tool-less questions to several AIs and their answers.
  ozoAskMigration,
  // Ozo chat (0050): talk to one AI, bring the others in; each AI turn is an Ask, so the worker is unchanged.
  ozoChatMigration,
];

export function databasePath(config: HostConfig): string {
  return join(config.dataDir, "mission.sqlite");
}

export function openDatabase(config: HostConfig): DatabaseSync {
  ensureDataDir(config);
  const file = databasePath(config);
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  try {
    db.exec("pragma busy_timeout = 4000; pragma journal_mode = WAL; pragma foreign_keys = ON; pragma trusted_schema = OFF");
    applyMigrations(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function applyMigrations(db: DatabaseSync): string[] {
  db.exec("begin immediate");
  try {
    db.exec("create table if not exists schema_migrations (name text primary key, applied_at integer not null)");
    const applied = new Set(db.prepare("select name from schema_migrations").all().map((row) => row.name));
    if ([...applied].some((name) => !MIGRATIONS.some((migration) => migration.name === name))) {
      throw new Error("Database has unsupported migrations");
    }
    const fresh: string[] = [];
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue;
      db.exec(migration.sql);
      db.prepare("insert into schema_migrations (name, applied_at) values (?, ?)").run(migration.name, Date.now());
      fresh.push(migration.name);
    }
    db.exec("commit");
    return fresh;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

export async function writeBackupFile(db: DatabaseSync, destination: string): Promise<void> {
  const { backup } = await import("node:sqlite");
  await backup(db, destination);
}

/** Import profile and readings only. Keep live accounts, collector revocations and audit history. */
export function restoreData(db: DatabaseSync, incomingPath: string, dataDir: string): void {
  db.prepare("attach database ? as incoming").run(incomingPath);
  try {
    const integrity = db.prepare("pragma incoming.integrity_check").all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
      throw new Error("Backup failed integrity check");
    }
    for (const table of ["schema_migrations", "app_state", "telemetry"]) {
      const remote = db.prepare(`pragma incoming.table_xinfo(${table})`).all();
      const local = db.prepare(`pragma main.table_xinfo(${table})`).all();
      const entry = db.prepare("select type from incoming.sqlite_schema where name = ?").get(table);
      if (entry?.type !== "table" || JSON.stringify(remote) !== JSON.stringify(local)) {
        throw new Error("Incompatible backup schema");
      }
    }
    const versions = db.prepare("select name from incoming.schema_migrations").all();
    if (!versions.some((row) => row.name === MIGRATIONS[0]?.name) ||
        versions.some((row) => !MIGRATIONS.some((migration) => migration.name === row.name))) {
      throw new Error("Incompatible backup version");
    }
    const staging = mkdtempSync(join(dataDir, ".pre-restore-"));
    try {
      const rollback = join(staging, "mission.sqlite");
      db.prepare("vacuum main into ?").run(rollback);
      chmodSync(rollback, 0o600);
      renameSync(rollback, join(dataDir, "pre-restore.sqlite"));
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    db.exec("begin immediate");
    try {
      db.exec(`
        delete from main.app_state;
        insert into main.app_state (id, revision, document, updated_at)
          select id, revision, document, updated_at from incoming.app_state;
        delete from main.telemetry;
        insert into main.telemetry (id, collector_id, received_at, collected_at, payload)
          select t.id, t.collector_id, t.received_at, t.collected_at, t.payload
          from incoming.telemetry t join main.collectors c on c.id = t.collector_id;
        delete from main.sessions;
      `);
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  } finally {
    db.exec("detach database incoming");
  }
}
