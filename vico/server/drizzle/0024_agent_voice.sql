ALTER TABLE `agents` ADD COLUMN `voice_asr_model_id` text;--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `voice_tts_model_id` text;--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `voice_config` text;
