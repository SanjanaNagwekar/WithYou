-- Phase 1: consent tiers (ADR 0003), provenance watermarks (ADR 0004), message-safety audit.
ALTER TABLE `voices` ADD `consent_tier` text DEFAULT 'attested' NOT NULL;
--> statement-breakpoint
ALTER TABLE `voices` ADD `consent_verified_at` text;
--> statement-breakpoint
ALTER TABLE `voices` ADD `consent_similarity` real;
--> statement-breakpoint
ALTER TABLE `voices` ADD `consent_transcript_score` real;
--> statement-breakpoint
ALTER TABLE `voices` ADD `consent_reference_recording_id` text;
--> statement-breakpoint
ALTER TABLE `voices` ADD `consent_evidence_key` text;
--> statement-breakpoint
ALTER TABLE `voices` ADD `clone_recording_id` text;
--> statement-breakpoint
CREATE TABLE `consent_challenges` (
  `id` text PRIMARY KEY NOT NULL,
  `owner` text NOT NULL,
  `voice_id` text NOT NULL,
  `phrase` text NOT NULL,
  `expires_at` text NOT NULL,
  `used_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_consent_challenges_owner_voice` ON `consent_challenges` (`owner`,`voice_id`);
--> statement-breakpoint
CREATE INDEX `idx_consent_challenges_owner_created` ON `consent_challenges` (`owner`,`created_at`);
--> statement-breakpoint
CREATE TABLE `consent_attempts` (
  `id` text PRIMARY KEY NOT NULL,
  `owner` text NOT NULL,
  `voice_id` text NOT NULL,
  `challenge_id` text NOT NULL,
  `reference_recording_id` text NOT NULL,
  `passed` integer NOT NULL,
  `transcript_score` real NOT NULL,
  `speaker_similarity` real NOT NULL,
  `reasons` text NOT NULL,
  `asr_model` text NOT NULL,
  `speaker_model` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_consent_attempts_owner_voice_created` ON `consent_attempts` (`owner`,`voice_id`,`created_at`);
--> statement-breakpoint
ALTER TABLE `generation_runs` ADD `watermark_latency_ms` integer;
--> statement-breakpoint
ALTER TABLE `recordings` ADD `watermark_payload` integer;
--> statement-breakpoint
ALTER TABLE `recordings` ADD `watermark_model` text;
--> statement-breakpoint
ALTER TABLE `recordings` ADD `watermark_detection_score` real;
--> statement-breakpoint
CREATE TABLE `safety_events` (
  `id` text PRIMARY KEY NOT NULL,
  `owner` text NOT NULL,
  `voice_id` text NOT NULL,
  `action` text NOT NULL,
  `category` text NOT NULL,
  `confidence` real NOT NULL,
  `rationale_code` text NOT NULL,
  `classifier` text NOT NULL,
  `model` text NOT NULL,
  `latency_ms` integer NOT NULL,
  `input_characters` integer NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_safety_events_owner_created` ON `safety_events` (`owner`,`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_safety_events_action_created` ON `safety_events` (`action`,`created_at`);
