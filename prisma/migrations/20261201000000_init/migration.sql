-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ProjectKind" AS ENUM ('demo', 'launch');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('draft', 'uploaded', 'processing', 'ready', 'rendering', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'processing', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('process', 'script', 'voice', 'autocut', 'proxy', 'render', 'vision', 'thumbnail', 'launch', 'translate', 'language_voice');

-- CreateEnum
CREATE TYPE "SceneType" AS ENUM ('head', 'body', 'end');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('source', 'proxy', 'filmstrip', 'edit', 'audio', 'voice', 'music', 'image', 'thumbnail', 'font', 'render', 'master', 'subtitle', 'script', 'page', 'original');

-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('click', 'typing', 'scroll', 'navigation', 'selection', 'hover', 'unknown');

-- CreateEnum
CREATE TYPE "ActionSource" AS ENUM ('metadata', 'vision', 'manual');

-- CreateEnum
CREATE TYPE "StepRunStatus" AS ENUM ('running', 'completed', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'draft',
    "kind" "ProjectKind" NOT NULL DEFAULT 'demo',
    "tone" TEXT,
    "audience" TEXT,
    "purpose" TEXT,
    "keepTerms" JSONB,
    "instructions" TEXT,
    "scriptPrompt" TEXT,
    "scriptModel" TEXT,
    "cutPlan" JSONB,
    "videoAnalysis" JSONB,
    "frameJudgement" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoAsset" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "durationSeconds" DOUBLE PRECISION,
    "width" INTEGER,
    "height" INTEGER,
    "fps" DOUBLE PRECISION,
    "kind" "AssetKind" NOT NULL DEFAULT 'source',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transcript" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "language" TEXT,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transcript_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranscriptSegment" (
    "id" TEXT NOT NULL,
    "transcriptId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "start" DOUBLE PRECISION NOT NULL,
    "end" DOUBLE PRECISION NOT NULL,
    "text" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,

    CONSTRAINT "TranscriptSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Script" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "tone" TEXT,
    "audience" TEXT,
    "edl" JSONB,
    "cards" JSONB,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Script_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Scene" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "scriptId" TEXT,
    "type" "SceneType" NOT NULL DEFAULT 'body',
    "index" INTEGER NOT NULL,
    "script" TEXT NOT NULL DEFAULT '',
    "sourceStart" DOUBLE PRECISION,
    "sourceEnd" DOUBLE PRECISION,
    "pauseBefore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "duration" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Scene_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Action" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "timestamp" DOUBLE PRECISION NOT NULL,
    "type" "ActionType" NOT NULL DEFAULT 'unknown',
    "source" "ActionSource" NOT NULL DEFAULT 'vision',
    "label" TEXT,
    "x" DOUBLE PRECISION,
    "y" DOUBLE PRECISION,
    "width" DOUBLE PRECISION,
    "height" DOUBLE PRECISION,
    "focusMode" TEXT NOT NULL DEFAULT 'zoom-cursor',
    "zoom" DOUBLE PRECISION NOT NULL DEFAULT 1.35,
    "focusDuration" DOUBLE PRECISION NOT NULL DEFAULT 1.5,
    "confidence" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Action_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoiceAsset" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "sceneId" TEXT,
    "bookend" TEXT,
    "assetId" TEXT,
    "provider" TEXT NOT NULL,
    "voiceId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "durationSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoiceAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Timeline" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Timeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineRevision" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TimelineRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "step" TEXT,
    "progress" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "error" TEXT,
    "errorCode" TEXT,
    "result" JSONB,
    "lockedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RenderJob" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 1920,
    "height" INTEGER NOT NULL DEFAULT 1080,
    "fps" INTEGER NOT NULL DEFAULT 30,
    "format" TEXT NOT NULL DEFAULT 'mp4',
    "codec" TEXT NOT NULL DEFAULT 'h264',
    "crf" INTEGER NOT NULL DEFAULT 18,
    "timelineSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RenderJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "operation" TEXT,
    "jobId" TEXT,
    "model" TEXT,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RenderOutput" (
    "id" TEXT NOT NULL,
    "renderJobId" TEXT NOT NULL,
    "assetId" TEXT,
    "key" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "durationSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RenderOutput_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "brandKit" JSONB,
    "openaiApiKey" TEXT,
    "elevenLabsApiKey" TEXT,
    "elevenLabsVoiceId" TEXT,
    "elevenLabsModel" TEXT,
    "elevenLabsFormat" TEXT,
    "providerMode" TEXT,
    "geminiApiKey" TEXT,
    "geminiModel" TEXT,
    "anthropicApiKey" TEXT,
    "anthropicModel" TEXT,
    "openrouterApiKey" TEXT,
    "openrouterVideoModel" TEXT,
    "openrouterScriptModel" TEXT,
    "transcriptionModel" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Setting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobFailure" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "step" TEXT,
    "message" TEXT NOT NULL,
    "code" TEXT,
    "retryable" BOOLEAN NOT NULL,
    "stack" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobFailure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StepRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "step" TEXT NOT NULL,
    "status" "StepRunStatus" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "snapshot" JSONB,
    "snapshotBytes" INTEGER,
    "error" TEXT,

    CONSTRAINT "StepRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LaunchVersion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "jobId" TEXT NOT NULL,
    "request" TEXT NOT NULL,
    "summary" TEXT,
    "script" TEXT,
    "videoKey" TEXT,
    "thumbnailKey" TEXT,
    "durationSeconds" DOUBLE PRECISION,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "pageKey" TEXT,
    "pageKind" TEXT,
    "templateId" TEXT,
    "screenCharacters" INTEGER,
    "screenTexts" JSONB,

    CONSTRAINT "LaunchVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoLanguage" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "launchVersionId" TEXT,
    "language" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sourceFingerprint" TEXT NOT NULL,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "depth" TEXT NOT NULL DEFAULT 'voice',
    "texts" JSONB NOT NULL DEFAULT '[]',
    "made" JSONB,
    "videoKey" TEXT,
    "audioKey" TEXT,
    "vttKey" TEXT,
    "srtKey" TEXT,
    "scriptKey" TEXT,
    "jobId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoLanguage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Share" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "launchVersionId" TEXT,
    "startIn" TEXT NOT NULL DEFAULT 'viewer',
    "subtitlesWhenMuted" BOOLEAN NOT NULL DEFAULT true,
    "emailGate" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Share_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareView" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "watchedSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "durationSeconds" DOUBLE PRECISION NOT NULL,
    "leadId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShareView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareLead" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShareLead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Project_updatedAt_idx" ON "Project"("updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "VideoAsset_key_key" ON "VideoAsset"("key");

-- CreateIndex
CREATE INDEX "VideoAsset_projectId_kind_idx" ON "VideoAsset"("projectId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Transcript_projectId_key" ON "Transcript"("projectId");

-- CreateIndex
CREATE INDEX "TranscriptSegment_transcriptId_start_idx" ON "TranscriptSegment"("transcriptId", "start");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptSegment_transcriptId_index_key" ON "TranscriptSegment"("transcriptId", "index");

-- CreateIndex
CREATE INDEX "Script_projectId_isCurrent_idx" ON "Script"("projectId", "isCurrent");

-- CreateIndex
CREATE UNIQUE INDEX "Script_projectId_version_key" ON "Script"("projectId", "version");

-- CreateIndex
CREATE INDEX "Scene_projectId_index_idx" ON "Scene"("projectId", "index");

-- CreateIndex
CREATE INDEX "Action_projectId_timestamp_idx" ON "Action"("projectId", "timestamp");

-- CreateIndex
CREATE INDEX "VoiceAsset_projectId_textHash_idx" ON "VoiceAsset"("projectId", "textHash");

-- CreateIndex
CREATE INDEX "VoiceAsset_projectId_bookend_idx" ON "VoiceAsset"("projectId", "bookend");

-- CreateIndex
CREATE UNIQUE INDEX "Timeline_projectId_key" ON "Timeline"("projectId");

-- CreateIndex
CREATE INDEX "TimelineRevision_projectId_createdAt_idx" ON "TimelineRevision"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TimelineRevision_projectId_version_key" ON "TimelineRevision"("projectId", "version");

-- CreateIndex
CREATE INDEX "Job_status_createdAt_idx" ON "Job"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Job_projectId_type_idx" ON "Job"("projectId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "RenderJob_jobId_key" ON "RenderJob"("jobId");

-- CreateIndex
CREATE INDEX "RenderJob_projectId_createdAt_idx" ON "RenderJob"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_projectId_idx" ON "UsageEvent"("projectId");

-- CreateIndex
CREATE INDEX "UsageEvent_jobId_idx" ON "UsageEvent"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "RenderOutput_renderJobId_key" ON "RenderOutput"("renderJobId");

-- CreateIndex
CREATE INDEX "JobFailure_jobId_createdAt_idx" ON "JobFailure"("jobId", "createdAt");

-- CreateIndex
CREATE INDEX "JobFailure_createdAt_idx" ON "JobFailure"("createdAt");

-- CreateIndex
CREATE INDEX "StepRun_projectId_startedAt_idx" ON "StepRun"("projectId", "startedAt");

-- CreateIndex
CREATE INDEX "StepRun_projectId_step_startedAt_idx" ON "StepRun"("projectId", "step", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LaunchVersion_jobId_key" ON "LaunchVersion"("jobId");

-- CreateIndex
CREATE INDEX "LaunchVersion_projectId_status_idx" ON "LaunchVersion"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LaunchVersion_projectId_number_key" ON "LaunchVersion"("projectId", "number");

-- CreateIndex
CREATE INDEX "VideoLanguage_projectId_status_idx" ON "VideoLanguage"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VideoLanguage_projectId_launchVersionId_language_key" ON "VideoLanguage"("projectId", "launchVersionId", "language");

-- CreateIndex
CREATE UNIQUE INDEX "Share_projectId_key" ON "Share"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "Share_slug_key" ON "Share"("slug");

-- CreateIndex
CREATE INDEX "ShareView_shareId_startedAt_idx" ON "ShareView"("shareId", "startedAt");

-- CreateIndex
CREATE INDEX "ShareView_leadId_idx" ON "ShareView"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "ShareLead_shareId_email_key" ON "ShareLead"("shareId", "email");

-- AddForeignKey
ALTER TABLE "VideoAsset" ADD CONSTRAINT "VideoAsset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscriptSegment" ADD CONSTRAINT "TranscriptSegment_transcriptId_fkey" FOREIGN KEY ("transcriptId") REFERENCES "Transcript"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Script" ADD CONSTRAINT "Script_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_scriptId_fkey" FOREIGN KEY ("scriptId") REFERENCES "Script"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Action" ADD CONSTRAINT "Action_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceAsset" ADD CONSTRAINT "VoiceAsset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceAsset" ADD CONSTRAINT "VoiceAsset_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceAsset" ADD CONSTRAINT "VoiceAsset_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "VideoAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timeline" ADD CONSTRAINT "Timeline_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineRevision" ADD CONSTRAINT "TimelineRevision_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderJob" ADD CONSTRAINT "RenderJob_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderJob" ADD CONSTRAINT "RenderJob_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderOutput" ADD CONSTRAINT "RenderOutput_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderOutput" ADD CONSTRAINT "RenderOutput_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "VideoAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobFailure" ADD CONSTRAINT "JobFailure_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StepRun" ADD CONSTRAINT "StepRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StepRun" ADD CONSTRAINT "StepRun_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LaunchVersion" ADD CONSTRAINT "LaunchVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoLanguage" ADD CONSTRAINT "VideoLanguage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoLanguage" ADD CONSTRAINT "VideoLanguage_launchVersionId_fkey" FOREIGN KEY ("launchVersionId") REFERENCES "LaunchVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Share" ADD CONSTRAINT "Share_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Share" ADD CONSTRAINT "Share_launchVersionId_fkey" FOREIGN KEY ("launchVersionId") REFERENCES "LaunchVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareView" ADD CONSTRAINT "ShareView_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "Share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareView" ADD CONSTRAINT "ShareView_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "ShareLead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareLead" ADD CONSTRAINT "ShareLead_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "Share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

