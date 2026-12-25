CREATE TYPE "public"."prediction_bucket" AS ENUM('0-5', '6-10', '11+');--> statement-breakpoint
CREATE TYPE "public"."chat_status" AS ENUM('visible', 'retracted');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('fan', 'admin');--> statement-breakpoint
CREATE TYPE "public"."timeline_kind" AS ENUM('start', 'pause', 'resume', 'speed', 'reset', 'inject');--> statement-breakpoint
CREATE TABLE "balls" (
	"match_id" text NOT NULL,
	"seq" integer NOT NULL,
	"edition_id" text NOT NULL,
	"innings" smallint NOT NULL,
	"over" smallint NOT NULL,
	"ball" smallint NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "balls_match_id_seq_pk" PRIMARY KEY("match_id","seq")
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"status" "chat_status" DEFAULT 'visible' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_reports" (
	"message_id" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_reports_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "editions" (
	"id" text PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"epoch_id" integer NOT NULL,
	"n" integer NOT NULL,
	"start_seq" integer NOT NULL,
	"end_seq" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "innings_summaries" (
	"edition_id" text NOT NULL,
	"innings" smallint NOT NULL,
	"summary" text NOT NULL,
	"highlights" jsonb NOT NULL,
	"provider" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "innings_summaries_edition_id_innings_pk" PRIMARY KEY("edition_id","innings")
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"team_a" text NOT NULL,
	"team_b" text NOT NULL,
	"seed" integer NOT NULL,
	"epoch_ms" bigint NOT NULL,
	"epoch_id" integer DEFAULT 1 NOT NULL,
	"interval_ms" integer DEFAULT 2500 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"match_id" text NOT NULL,
	"edition_id" text NOT NULL,
	"innings" smallint NOT NULL,
	"over" smallint NOT NULL,
	"bucket" "prediction_bucket" NOT NULL,
	"points" integer,
	"voided" boolean DEFAULT false NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"match_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"keys" jsonb NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '1 hour' NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeline" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"epoch_id" integer NOT NULL,
	"from_seq" integer NOT NULL,
	"kind" timeline_kind NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "role" DEFAULT 'fan' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_reports" ADD CONSTRAINT "chat_reports_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_reports" ADD CONSTRAINT "chat_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editions" ADD CONSTRAINT "editions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline" ADD CONSTRAINT "timeline_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline" ADD CONSTRAINT "timeline_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_messages_match_id_idx" ON "chat_messages" USING btree ("match_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "editions_match_epoch_n_key" ON "editions" USING btree ("match_id","epoch_id","n");--> statement-breakpoint
CREATE UNIQUE INDEX "predictions_user_over_key" ON "predictions" USING btree ("user_id","edition_id","innings","over");--> statement-breakpoint
CREATE INDEX "predictions_over_idx" ON "predictions" USING btree ("edition_id","innings","over");--> statement-breakpoint
CREATE INDEX "predictions_match_settled_idx" ON "predictions" USING btree ("match_id","settled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_match_key" ON "push_subscriptions" USING btree ("endpoint","match_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_match_expires_idx" ON "push_subscriptions" USING btree ("match_id","expires_at");--> statement-breakpoint
CREATE INDEX "timeline_match_seq_idx" ON "timeline" USING btree ("match_id","epoch_id","from_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree ("email");