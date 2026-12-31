INSERT INTO opencode_servers (name, base_url, password, default_directory, concurrency, timeout_secs, enabled, version, agents_json, models_json, last_test_message, created_at, updated_at)
SELECT '示例 OpenCode 服务器', 'https://your-opencode-server.example.com', '', '', 2, 900, 1, '', '[]', '[]', '待填写密码：点「编辑」填入 OpenCode 服务器密码，保存后点「测试连接」同步 Agent 与模型。', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (
  SELECT 1 FROM opencode_servers
  WHERE base_url = 'https://your-opencode-server.example.com'
);
