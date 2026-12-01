-- 仓库点击流水：记录用户从推送短链点进 GitHub 的那一下。
-- 用途：attention 画像的正信号 + 曝光去重（点过的不再推）。
-- 隐私：userid 只存 HMAC hash，不存 IP；UA 仅用于过滤假点击。
--> statement-breakpoint
CREATE TABLE "repo_clicks" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_hash" text NOT NULL,
	"repo" text NOT NULL,
	"source" text DEFAULT 'wechat' NOT NULL,
	"ua" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "repo_clicks_user_created_at_idx" ON "repo_clicks" USING btree ("user_hash","created_at");--> statement-breakpoint
CREATE INDEX "repo_clicks_repo_created_at_idx" ON "repo_clicks" USING btree ("repo","created_at");--> statement-breakpoint
CREATE INDEX "repo_clicks_created_at_idx" ON "repo_clicks" USING btree ("created_at");
