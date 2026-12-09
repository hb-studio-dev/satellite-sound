# GitHub Pages セットアップ

既存リポジトリ satellite-sound のルートに内容をコピーします（.github などの隠しファイルも含む）。既存の独自編集はバックアップしてください。main を既定ブランチとする構成です。

1. Settings > Pages > Source を GitHub Actions に設定。
2. CelesTrak の利用規約 https://celestrak.org/usage-policy.php を確認し、公開再配信の可否を提供元に確認してください。
3. 許可確認後、Settings > Secrets and variables > Actions > Variables > New repository variable で CELESTRAK_ENABLED = true を作成。
4. ファイルを commit/push。Actions > Satellite Sound - Update and Deploy > Run workflow（resume はオフ）を実行。
5. 成功すると Pages に公開されます。URL は Settings > Pages で確認できます。

定期取得は4時間ごと（UTCの0,4,8,12,16,20時の17分）。最短取得間隔は2時間。通常のコードpushではCelesTrakへ接続しません。取得や検証の失敗時は既存のCSVを維持します。タイムアウトなど一時的な通信障害は同じ実行内で再試行せず、前回試行から最低2時間経過した次回の定期実行で再取得します。HTTP 403・429を含むすべての非200応答（500・503やリダイレクトも含む）、無効なCSV、その他の不明なエラーでは自動取得を停止します。原因を調査した後のみ resume をオンにして実行します。GitHub Actions が main に状態とCSVを書き込むので、ローカル編集前には git pull --rebase で同期してください。main の保護設定により書き込みできない場合は、構成の調整が必要です。公開CSVのGit履歴は増えます。Actionsの定期実行は遅延・停止することがあります。実サービスでの通信とデプロイは未検証です。
