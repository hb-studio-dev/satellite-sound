# GitHub Pages セットアップ

既存リポジトリ satellite-sound のルートに内容をコピーします（.github などの隠しファイルも含む）。既存の独自編集はバックアップしてください。main を既定ブランチとする構成です。

1. Settings > Pages > Source を GitHub Actions に設定。
2. CelesTrak の利用規約 https://celestrak.org/usage-policy.php を確認し、公開再配信の可否を提供元に確認してください。
3. 許可確認後、Settings > Secrets and variables > Actions > Variables > New repository variable で CELESTRAK_ENABLED = true を作成。
4. ファイルを commit/push。Actions > Satellite Sound - Update and Deploy > Run workflow（resume はオフ）を実行。
5. 成功すると Pages に公開されます。URL は Settings > Pages で確認できます。

定期取得は4時間ごと（UTCの0,4,8,12,16,20時の17分）。最短取得間隔は2時間。通常のコードpushではCelesTrakへ接続しません。取得前に公式GPディレクトリ（jsonDir.php）のFILE_MTIMEを照合し、前回正常取得時の更新時刻より新しい場合だけCSVをダウンロードします。更新時刻が同じ場合は既存CSVを利用し、CSVへのリクエストは行いません。取得や検証の失敗時は既存のCSVを維持します。タイムアウトなど一時的な通信障害は同じ実行内で再試行せず、前回試行から最低2時間経過した次回の定期実行で再取得します。HTTP 403・429を含むすべての非200応答（500・503やリダイレクトも含む）、無効なCSV、その他の不明なエラーでは自動取得を停止します。原因を調査した後のみ resume をオンにして実行します。GitHub Actions が main に状態とCSVを書き込むので、ローカル編集前には git pull --rebase で同期してください。main の保護設定により書き込みできない場合は、構成の調整が必要です。公開CSVのGit履歴は増えます。Actionsの定期実行は遅延・停止することがあります。実サービスでの通信とデプロイは未検証です。

### HTTP 403 などで停止した場合

CelesTrak は Active グループなどについて、同一データの重複ダウンロードや利用制限超過等に HTTP 403 を返す場合があります。GitHub Actions の共有IPについては他の利用者のアクセス状況も制御できないため、取得間隔が正しくても拒否される可能性があります。特定の原因は応答本文で確認します。

1. Actions の update_orbits > Update shared orbital data ログと .satellite-update.json を確認します。新しい実装では失敗した段階（GPディレクトリ／CSV）と、取得できた場合は短いHTTP応答本文も記録します。
2. CelesTrak の https://celestrak.org/usage-policy.php を確認し、拒否理由を調査します。解消していない制限を迂回したり、連続して再実行したりしないでください。取得元への確認が必要であれば、その指示に従います。
3. 原因が解消し、再開可能と判断できた場合に限り、Actions > Satellite Sound - Update and Deploy > Run workflow（main、resume をオン）を1回実行します。前回試行から2時間未満の場合はCSV取得を行いません。
4. Published ... satellites が出力され、CSVと .satellite-update.json の paused=false、source_mtime、last_success が更新されていることを確認します。ディレクトリ時刻に変化がない場合は正常スキップとなります。
5. 再度403になったら、繰り返しresumeせず取得元に詳細を確認します。必要な場合は許可を得た取得経路で入手済みのCSVを `python3 update_satellites.py --import-csv /path/to/satellites.csv` で検証・取り込みできます（外部リクエストなし）。

検証: `python3 -m unittest -v test_update_satellites`（ネットワークアクセスなし）。
