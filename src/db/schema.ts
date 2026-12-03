import {sqliteTable,text,integer,real,index,uniqueIndex} from 'drizzle-orm/sqlite-core';

export const users=sqliteTable('user',{
 id:text('id').primaryKey(),
 name:text('name').notNull(),
 email:text('email').notNull(),
 emailVerified:integer('emailVerified',{mode:'boolean'}).notNull().default(false),
 image:text('image'),
 createdAt:text('createdAt').notNull(),
 updatedAt:text('updatedAt').notNull(),
},t=>[uniqueIndex('user_email_unique').on(t.email)]);

export const sessions=sqliteTable('session',{
 id:text('id').primaryKey(),
 expiresAt:text('expiresAt').notNull(),
 token:text('token').notNull(),
 createdAt:text('createdAt').notNull(),
 updatedAt:text('updatedAt').notNull(),
 ipAddress:text('ipAddress'),
 userAgent:text('userAgent'),
 userId:text('userId').notNull().references(()=>users.id,{onDelete:'cascade'}),
},t=>[
 uniqueIndex('session_token_unique').on(t.token),
 index('session_userId_idx').on(t.userId),
]);

export const accounts=sqliteTable('account',{
 id:text('id').primaryKey(),
 accountId:text('accountId').notNull(),
 providerId:text('providerId').notNull(),
 userId:text('userId').notNull().references(()=>users.id,{onDelete:'cascade'}),
 accessToken:text('accessToken'),
 refreshToken:text('refreshToken'),
 idToken:text('idToken'),
 accessTokenExpiresAt:text('accessTokenExpiresAt'),
 refreshTokenExpiresAt:text('refreshTokenExpiresAt'),
 scope:text('scope'),
 password:text('password'),
 createdAt:text('createdAt').notNull(),
 updatedAt:text('updatedAt').notNull(),
},t=>[index('account_userId_idx').on(t.userId)]);

export const verifications=sqliteTable('verification',{
 id:text('id').primaryKey(),
 identifier:text('identifier').notNull(),
 value:text('value').notNull(),
 expiresAt:text('expiresAt').notNull(),
 createdAt:text('createdAt').notNull(),
 updatedAt:text('updatedAt').notNull(),
},t=>[index('verification_identifier_idx').on(t.identifier)]);

export const authRateLimits=sqliteTable('authRateLimit',{
 id:text('id').primaryKey(),
 key:text('key').notNull(),
 count:integer('count').notNull(),
 lastRequest:integer('lastRequest').notNull(),
},t=>[uniqueIndex('auth_rate_limit_key_unique').on(t.key)]);

export const requestLimits=sqliteTable('request_limits',{
 key:text('key').primaryKey(),
 count:integer('count').notNull(),
 windowStart:integer('window_start').notNull(),
});

export const voices=sqliteTable('voices',{id:text('id').primaryKey(),owner:text('owner').notNull(),name:text('name').notNull(),relationship:text('relationship').notNull(),voiceId:text('voice_id'),localizationGender:text('localization_gender'),consentAt:text('consent_at').notNull(),consentTier:text('consent_tier').notNull().default('attested'),consentVerifiedAt:text('consent_verified_at'),consentSimilarity:real('consent_similarity'),consentTranscriptScore:real('consent_transcript_score'),consentReferenceRecordingId:text('consent_reference_recording_id'),consentEvidenceKey:text('consent_evidence_key'),cloneRecordingId:text('clone_recording_id'),createdAt:text('created_at').notNull()},t=>[index('idx_voices_owner').on(t.owner)]);
export const voiceVariants=sqliteTable('voice_variants',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),language:text('language').notNull(),providerVoiceId:text('provider_voice_id').notNull(),createdAt:text('created_at').notNull()},t=>[
 index('idx_voice_variants_owner_voice').on(t.owner,t.voiceId),
 uniqueIndex('voice_variants_voice_language_unique').on(t.voiceId,t.language),
]);
export const recordings=sqliteTable('recordings',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),name:text('name').notNull(),kind:text('kind').notNull(),key:text('object_key').notNull(),mime:text('mime').notNull(),transcript:text('transcript').notNull().default(''),sourceTranscript:text('source_transcript').notNull().default(''),sourceLanguage:text('source_language').notNull().default('en'),targetLanguage:text('target_language').notNull().default('en'),translationProvider:text('translation_provider').notNull().default('none'),translationEdited:integer('translation_edited',{mode:'boolean'}).notNull().default(false),mood:text('mood').notNull().default('natural'),pace:real('pace').notNull().default(1),volume:real('volume').notNull().default(1),updatedAt:text('updated_at').notNull().default(''),watermarkPayload:integer('watermark_payload'),watermarkModel:text('watermark_model'),watermarkDetectionScore:real('watermark_detection_score'),createdAt:text('created_at').notNull()},t=>[index('idx_recordings_owner_voice').on(t.owner,t.voiceId)]);
export const locks=sqliteTable('generation_locks',{voiceId:text('voice_id').primaryKey(),expires:integer('expires').notNull()});
export const generationEvents=sqliteTable('generation_events',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),recordingId:text('recording_id').notNull(),action:text('action').notNull(),createdAt:text('created_at').notNull()},t=>[index('idx_generation_events_owner_created').on(t.owner,t.createdAt),index('idx_generation_events_created').on(t.createdAt)]);
export const generationRuns=sqliteTable('generation_runs',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),recordingId:text('recording_id'),operation:text('operation').notNull(),provider:text('provider').notNull(),model:text('model').notNull(),sourceLanguage:text('source_language').notNull().default('en'),targetLanguage:text('target_language').notNull(),inputCharacters:integer('input_characters').notNull(),referenceBytes:integer('reference_bytes'),translationProvider:text('translation_provider').notNull().default('none'),translationLatencyMs:integer('translation_latency_ms'),cloneLatencyMs:integer('clone_latency_ms'),localizationLatencyMs:integer('localization_latency_ms'),synthesisLatencyMs:integer('synthesis_latency_ms'),watermarkLatencyMs:integer('watermark_latency_ms'),totalLatencyMs:integer('total_latency_ms'),outputBytes:integer('output_bytes'),status:text('status').notNull(),errorCategory:text('error_category'),createdAt:text('created_at').notNull(),completedAt:text('completed_at')},t=>[index('idx_generation_runs_owner_created').on(t.owner,t.createdAt),index('idx_generation_runs_status_created').on(t.status,t.createdAt),index('idx_generation_runs_model_language').on(t.provider,t.model,t.targetLanguage)]);
export const benchmarkRuns=sqliteTable('benchmark_runs',{id:text('id').primaryKey(),owner:text('owner').notNull(),name:text('name').notNull(),status:text('status').notNull(),promptSetVersion:text('prompt_set_version').notNull(),experimentConfigJson:text('experiment_config_json').notNull(),consentConfirmedAt:text('consent_confirmed_at').notNull(),createdAt:text('created_at').notNull(),completedAt:text('completed_at')},t=>[index('idx_benchmark_runs_owner_created').on(t.owner,t.createdAt)]);
export const benchmarkCases=sqliteTable('benchmark_cases',{id:text('id').primaryKey(),benchmarkRunId:text('benchmark_run_id').notNull(),anonymousSpeakerId:text('anonymous_speaker_id').notNull(),sourceRecordingId:text('source_recording_id').notNull(),promptKey:text('prompt_key').notNull(),promptSha256:text('prompt_sha256').notNull(),language:text('language').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_case_unique').on(t.benchmarkRunId,t.anonymousSpeakerId,t.promptKey,t.language),index('idx_benchmark_cases_run').on(t.benchmarkRunId)]);
export const benchmarkOutputs=sqliteTable('benchmark_outputs',{id:text('id').primaryKey(),benchmarkCaseId:text('benchmark_case_id').notNull(),generationRunId:text('generation_run_id').notNull(),recordingId:text('recording_id').notNull(),provider:text('provider').notNull(),model:text('model').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_output_generation_unique').on(t.generationRunId),uniqueIndex('benchmark_output_model_unique').on(t.benchmarkCaseId,t.provider,t.model)]);
export const benchmarkScores=sqliteTable('benchmark_scores',{id:text('id').primaryKey(),benchmarkOutputId:text('benchmark_output_id').notNull(),metric:text('metric').notNull(),value:real('value').notNull(),evaluator:text('evaluator').notNull(),evaluatorVersion:text('evaluator_version').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_score_unique').on(t.benchmarkOutputId,t.metric,t.evaluator,t.evaluatorVersion),index('idx_benchmark_scores_output').on(t.benchmarkOutputId)]);
export const benchmarkRatings=sqliteTable('benchmark_ratings',{id:text('id').primaryKey(),benchmarkOutputId:text('benchmark_output_id').notNull(),anonymousReviewerId:text('anonymous_reviewer_id').notNull(),speakerSimilarity:integer('speaker_similarity').notNull(),naturalness:integer('naturalness').notNull(),pronunciationAccuracy:integer('pronunciation_accuracy').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_rating_unique').on(t.benchmarkOutputId,t.anonymousReviewerId),index('idx_benchmark_ratings_output').on(t.benchmarkOutputId)]);
export const benchmarkReviewSurveys=sqliteTable('benchmark_review_surveys',{id:text('id').primaryKey(),runId:text('run_id').notNull(),title:text('title').notNull(),status:text('status').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_review_survey_run_unique').on(t.runId)]);
export const benchmarkReviewInvites=sqliteTable('benchmark_review_invites',{id:text('id').primaryKey(),surveyId:text('survey_id').notNull(),reviewerLabel:text('reviewer_label').notNull(),tokenHash:text('token_hash').notNull(),createdAt:text('created_at').notNull(),completedAt:text('completed_at')},t=>[uniqueIndex('benchmark_review_invite_token_unique').on(t.tokenHash),index('idx_benchmark_review_invites_survey').on(t.surveyId)]);
export const benchmarkReviewItems=sqliteTable('benchmark_review_items',{id:text('id').primaryKey(),inviteId:text('invite_id').notNull(),position:integer('position').notNull(),caseId:text('case_id').notNull(),speakerId:text('speaker_id').notNull(),promptText:text('prompt_text').notNull(),referenceKey:text('reference_key').notNull(),candidateAKey:text('candidate_a_key').notNull(),candidateBKey:text('candidate_b_key').notNull(),candidateAProvider:text('candidate_a_provider').notNull(),candidateBProvider:text('candidate_b_provider').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('benchmark_review_item_invite_case_unique').on(t.inviteId,t.caseId),uniqueIndex('benchmark_review_item_position_unique').on(t.inviteId,t.position),index('idx_benchmark_review_items_invite').on(t.inviteId)]);
export const benchmarkReviewResponses=sqliteTable('benchmark_review_responses',{id:text('id').primaryKey(),inviteId:text('invite_id').notNull(),itemId:text('item_id').notNull(),similarityChoice:text('similarity_choice').notNull(),naturalnessChoice:text('naturalness_choice').notNull(),pronunciationChoice:text('pronunciation_choice').notNull(),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()},t=>[uniqueIndex('benchmark_review_response_unique').on(t.inviteId,t.itemId),index('idx_benchmark_review_responses_invite').on(t.inviteId)]);
export const consentChallenges=sqliteTable('consent_challenges',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),phrase:text('phrase').notNull(),expiresAt:text('expires_at').notNull(),usedAt:text('used_at'),createdAt:text('created_at').notNull()},t=>[index('idx_consent_challenges_owner_voice').on(t.owner,t.voiceId),index('idx_consent_challenges_owner_created').on(t.owner,t.createdAt)]);
export const consentAttempts=sqliteTable('consent_attempts',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),challengeId:text('challenge_id').notNull(),referenceRecordingId:text('reference_recording_id').notNull(),passed:integer('passed',{mode:'boolean'}).notNull(),transcriptScore:real('transcript_score').notNull(),speakerSimilarity:real('speaker_similarity').notNull(),reasons:text('reasons').notNull(),asrModel:text('asr_model').notNull(),speakerModel:text('speaker_model').notNull(),createdAt:text('created_at').notNull()},t=>[index('idx_consent_attempts_owner_voice_created').on(t.owner,t.voiceId,t.createdAt)]);
export const safetyEvents=sqliteTable('safety_events',{id:text('id').primaryKey(),owner:text('owner').notNull(),voiceId:text('voice_id').notNull(),action:text('action').notNull(),category:text('category').notNull(),confidence:real('confidence').notNull(),rationaleCode:text('rationale_code').notNull(),classifier:text('classifier').notNull(),model:text('model').notNull(),latencyMs:integer('latency_ms').notNull(),inputCharacters:integer('input_characters').notNull(),createdAt:text('created_at').notNull()},t=>[index('idx_safety_events_owner_created').on(t.owner,t.createdAt),index('idx_safety_events_action_created').on(t.action,t.createdAt)]);
