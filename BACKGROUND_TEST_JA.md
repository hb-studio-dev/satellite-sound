# SATELLITONE バックグラウンド再生版

## 変更点
- デフォルトはAudioWorklet版。従来版は `?engine=legacy` で比較可能。
- 画面、FLAC音源、元の音響設定、音量フェーダーを保持。
- satellite.js 6.0.1 のSGP4をローカル同梱。約1.7万の軌道要素をレンダリングスレッドに渡し、小分けにして予測座標を計算。50msごとに座標・音量・再生対象を更新。
- 同梱ZIPのマニフェストと実ファイル名が一致していなかったため、実際の65種類（LONG 35、SHORT 30）からマニフェストを再生成。FLACは再生開始時に2本ずつPCMへデコード・転送し、Worklet内で新規再生を予約・ミックス。
- KU100の元のフィルター計算を使用して10°×半径8分割のバンクを生成、FFT畳み込み・補間で再現。従来のConvolver切替と厳密に同一ではなく、音質・負荷の比較が必要。
- ネイティブのリバーブ、コンプレッサー、ピーク制限、マスターフェーダーは継続使用。
- バックグラウンド中は取得済みの軌道要素・現在地・方位を使用。GPSとコンパスは画面復帰後に更新。サウンドが一切ない領域ではSafariが音声処理を止める可能性あり。
- `?debug=1` で実時間・新規音源数・座標演算回数・衛星カタログ数・処理間隔を測定、ロック解除後の差分を確認できる。レポートをコピー／保存可能。公開環境での長時間・複数端末の検証を推奨。

## 公開方法

従来どおりGitHub Pagesで公開できます。既存のActions設定はそのまま保持しています。詳しくは SETUP.md を参照してください。

- GitHub Pages側のHTTPS配信を利用するため、独自のHTTPSサーバーや証明書は不要です。
- AudioWorklet、位置情報などの利用に必要なセキュアコンテキストは維持してください。
- 通常のURLで新しいバックグラウンド再生エンジンが選択されます。
- `?engine=legacy` で従来版、`?debug=1` でWorklet診断パネルを利用できます。
- PCでの確認はプロジェクトのルートで `python3 -m http.server 8000 --bind 127.0.0.1` を実行し、http://localhost:8000/ を開いてください。
- ローカル検証用の証明書・秘密鍵はリポジトリに追加しないでください。

## テスト
```bash
node --test tests/*.test.cjs
python3 -m unittest discover -s tests -p 'test_*.py'
```
Node.jsでのテストはAudioWorkletの処理を模擬し、実際のカタログのSGP4計算、信号生成、FFTの動作を確認するもので、iPhoneのバックグラウンド動作や実時間の負荷保証ではない。

## 共有予測座標（ハイブリッド方式）
- 公開ワークフローでは既存の検証済み CSV から Node.js と同梱 satellite.js で8時間分の地球固定座標を生成します。CelesTrakへの追加アクセスはありません。上流更新が停止・失敗しても、既存 CSV の予測を生成します。
- 60秒間隔の XYZ（Float32、km）を30分単位のバイナリに格納し、端末では4点の3次補間を行います。描画・Workletとも同一データを参照します。端末は現在と次の30分区画を先読みし、画面を閉じていても取得済みの座標を利用できます。
- 取得失敗、期限切れ、不一致、無効な座標の場合は自動で従来のSGP4に戻ります。CSVのSHA-256と衛星ID順序、バイナリサイズで照合します。
- 診断パネルの SGP4 は端末での軌道計算回数、Precomputed は共有予測座標の使用回数です。起動直後は先読みが完了するまでSGP4が増えることがあります。
- 16,928基の場合、30分区画は約6.7 MB、先読み2区画は約13.4 MB（非圧縮）。生成ファイルはGitに追加せず、Pagesの公開成果物にだけ含めます。
- PRプレビューは本番の共有予測を参照します。初回導入のPRでは、本番に予測生成処理が未導入のためローカル計算へフォールバックします。生成済みデータを含む動作の確認はローカルで `node generate_orbits.cjs satellites.csv orbit-data` を実行してからHTTPサーバーを起動してください（ローカルの生成フォルダはGit対象外）。

## 精度を維持した音声処理の最適化
- AudioWorklet内のFFT（HRTF畳み込み）をWebAssembly化。FFTサイズ、元のFloat32格納精度、倍精度の中間演算、HRTFフィルター、補間、音量、リバーブおよび再生スケジュールは変更しません。
- 作業バッファを全ボイスで再利用し、値が変化しなくなったフィルターの平滑化演算を省略します。
- WASMが利用できないブラウザでは自動的にJavaScriptのFFTへフォールバックします。稼働中のAudioWorkletで処理するため、バックグラウンド再生の構造は変わりません。
- `?view=sky&debug=1` の診断パネルで DSP: WASM DSP を確認できます。`&dsp=js` を追加するとJavaScript DSPで比較できます（その他の最適化は有効）。
- WASMバイナリは `node tools/build_audio_wasm.cjs` で再生成できます。追加のコンパイラは不要です。
- テストでは7種類のサンプルレートでFFT結果を、48kHzのKU100フィルターおよび変化する定位で畳み込み出力を、従来のFloat32出力とビット単位で照合します。端末での消費電力・音飛び・バックグラウンド再生は実機で別途検証してください。

## 追加のDSP最適化・メモリ再利用
- FFTに加え、HRTF係数平滑化、複素数乗算、ゲイン／リバーブ量の平滑化、RMS計算、ドライ／ウェットミックスをWASMで実行します。従来どおり倍精度の中間演算とFloat32格納を維持します。
- 通常は起動時に音源数の2倍のボイス領域を確保して再利用し、HRTFフィルターはWASMメモリに常駐させます。想定外に多くの衛星が出入りする場合は従来どおり追加領域を確保するため、発音数を新たに制限しません。現行65音源の場合、48kHzで事前確保するフィルター・履歴は約2.3MiBです。
- 音源イベント、衛星の予測座標、抽出用データ構造を再利用し、リアルタイム処理中の一時オブジェクトを削減します。PCMの読み出し・補間、再生スケジューリング、軌道計算はJavaScript側に残します。ネイティブのリバーブとマスター処理は変更しません。
- 診断パネルの `DSP: WASM DSP`、`Voice pool`、`Extra voice allocations` で稼働状況を確認できます。`&dsp=js` はDSP全体のJavaScriptフォールバックを選択します。
- WASMメモリ常駐のフィルター、複数音源の重なり、44.1kHz音源の補間、ゲイン・リバーブ量の変化をJavaScript版とビット単位で照合します。実機での音飛び改善度は別途確認してください。

### 軌道予測WorkerとAndroidの音声遅延（更新）

- SGP4を実行するのはサーバーまたは専用Workerのみです。描画とAudioWorkletは同じ地球固定座標の予測ブロックを利用します。音声側の `propagations` は常に0で、Workerの計算回数は `workerPropagations` として別に記録されます。
- サーバーの予測期間は24時間。端末では現在から約1.5〜2時間分を先読みします。期限切れ・取得失敗時にはWorkerが同じ60秒サンプリング・三次補間形式で直近の短いブロックを生成し、その後約1時間先まで順次補充します。新しいCSVが届いた場合は古いカタログのブロックを破棄します。
- バックグラウンドではAudioWorkletは保持済みのブロックから自律して位置更新・音生成します。OSがWorkerやページを停止して予測の範囲を超えた場合は、音声を止めたりSGP4を音声スレッドで再実行したりせず最後の位置を保持します。復帰後に新しいブロックで更新を再開します。ブラウザによる無期限のバックグラウンド動作は保証できません。
- AndroidではAudioContextの `latencyHint: 'playback'` を使用します。実際のバッファはブラウザが決めるため、`baseLatency` / `outputLatency` を確認してください。サンプリングレート、HRTF、FFT、音源数は変更しません。
- `?view=sky&debug=1` で `renderMeanMs`, `renderMaxMs`, `overBudget`, `renderCount`, `lateGaps` を表示します。処理期限はコールバックの実フレーム数 / sampleRate から算出します。`timingClock` が Date.now の場合は時計の分解能に注意してください。これらはWorklet側の処理時間と間隔であり、OSの実際のunderrun回数ではありません。リバーブなど別ノードの処理時間も含まれません。
- LINE内ブラウザとChromeで、同じ場所・設定で再生してCopy reportを比較してください。

### アンビエント再生向けの長いバッファ（追加）

- 音の即時応答より再生効率を優先し、AudioContextに `latencyHint: 0.5`（500ms）と `renderSizeHint: 1664` を要求します。Androidに限らず使用します。実際の遅延・レンダー量子はブラウザが決定します。
- 実際のレンダー量子が1664（またはその倍数）であれば、48kHzで1664サンプル（34.7ms）の内部DSPブロック、FFT 2048、毎秒約28.85ブロックを使用します。対応する量子に応じて1536/640/512/128も選択可能です。1664の要求を拒否するブラウザでは512を試し、固定128フレームのブラウザでは従来の128ブロックに戻します。128フレームのコールバックに大きな計算バーストを集中させません。
- 48kHz、KU100のHRTF、FIR長、64bit中間演算、全音源数は維持します。可変フィルターの更新粒度はブロックに合わせて変わりますが、平滑化の時定数は同じです。軌道走査の予算もブロックサイズに合わせます。
- 音源と出力のサンプルレートが一致する場合はPCMの読み出しで不要な線形補間を省略します。発音予定まで無音のボイスはPCM生成ループを省き、ゲイン・リバーブの状態と過去のFIR残響を維持します。異なるレートの補間はそのまま残します。
- 診断モードでは `blockSize`, `fftSize`, `renderQuantumSize`, `renderSizeHint`, `baseLatency`, `outputLatency` を確認できます。比較用に `?view=sky&debug=1&latencyMs=1000&quantum=640` と指定できます（遅延20〜1500ms、量子128/512/640/1536/1664）。ブラウザの未対応・指定拒否時には安全な量子へ戻ります。
- 20同時ボイスのローカルDSPベンチマークでは、1秒分の音声生成に128ブロックで約324ms、512で約182ms、1664で約143msかかりました。実機の性能やOSの出力バッファを測った値ではありません。大ブロック未対応時はこのFFT削減効果が得られません。定常HRTFの1664対128の最大絶対差は約1.05e-7（Float32丸め誤差程度）です。

### 周期的な音切れの対策と比較

- 描画用約1.7万衛星の位置サンプルおよび補間ペアを、毎秒の境界で一括構築せず、前の秒から描画フレーム単位（最大2048件、目安2ms）で先読みします。完成したペアだけ交換し、以前のサンプルとペアの領域を再利用します。
- AudioWorklet内ではPCM生成を先に行い、残り時間に応じて位置走査を小分けに進めます。重いブロックでは走査のみ延期し、音声品質を落としません。
- 診断ログに `radar.maxSliceMs`, `radar.completedPairs`, `dspMaxMs`, `controlMaxMs`, `orbitMaxMs`, `orbitDeferrals` を追加します。
- `?view=sky&debug=1&radar=off` は比較専用でレーダー描画と前述の予測サンプル作成を停止します。通常のAudioWorklet音声は維持されます（旧エンジンとの併用は対象外）。
- `lateGaps` はコールバック間隔の計数です。大きな出力バッファではブラウザが複数のブロックをまとめて処理するため、実際の出力アンダーランを直接表すものではありません。

### ネイティブ音声グラフの切り分け

- `?view=sky&debug=1&radar=off&reverb=off` は診断専用です。HRTFと同時発音数を維持したまま、ウェット信号をミックスへ直接接続してConvolverNodeを実行しません。通常再生のリバーブは変更しません。
- `?view=sky&debug=1&radar=off&quantum=512` で2のべき乗のレンダー量子を比較できます。実際に選ばれたブロックサイズもログで確認してください。
- 対応ブラウザでは `AudioContext.playbackStats` の `underrunEvents`（回数）、`underrunDuration`（秒）、`totalDuration`（秒）およびレイテンシを取得します。 `playbackSinceStart` はSound Mode開始時点との差分です。未対応の場合はnullです。コールバック時間だけから実際のアンダーランを断定しません。
- 診断ログの `reverb` はリバーブの有効状態、IRの実際の長さ、チャンネル数を記録します。

### 数秒先行生成方式（試験エンジン）

- `?view=sky&debug=1&buffered=1` で試験版を有効にします。既存のリアルタイムAudioWorklet版は通常URLで維持します。
- 専用Workerで衛星位置補間、音源生成、HRTF、ドライ／ウェットミックス、フル長のIR畳み込みを行います。標準のConvolverNodeのRMS正規化係数を適用し、モノ／ステレオ／4ch IRを対応ルートで処理します。IR短縮や発音数制限は行いません。計算順序による小さな丸め誤差はあり得ます。
- 8192サンプルの完成PCMをMessageChannelでAudioWorkletへ転送し、消費済みのバッファをWorkerへ返却します。SharedArrayBufferやクロスオリジン分離ヘッダーは不要です。デフォルトは約5秒分（30チャンク、48kHzで5.12秒、ステレオ約1.88MiB）の固定プールで、約4秒分の先行生成後に消費を開始します。
- AudioWorkletはキューからの取り出し、枯渇時の10msフェード、再充填後のフェードインのみ。マスターコンプレッサー、リミッター、音量操作と出力ノードは従来通りです。音像と発音の変化はキューの分だけ遅れます。画面メーターはPCM消費時に対応する値を通知します。
- `bufferSeconds=10` などで2〜15秒の範囲を比較できます。既定のリアルタイム再生量子は512ですが、内部HRTF処理は1664サンプルを独立して使用します（`quantum` 指定時はその候補を使用）。
- 診断ログの `buffer` は再生キューの残量、最低残量、実際に消費した音声の時間、アンダーラン回数と秒数を、`producer` は生成済み時間と計算時間を記録します。ブラウザの出力アンダーランは引き続き `playbackStats` で別計測します。
- 端末やブラウザがバックグラウンドWorkerを完全停止すると、蓄えた音声を使い切った後は消費が止まります。実機検証前は試験版のみとし、バックグラウンドでの連続再生が確認できるまでは従来版を保持します。

### リアルタイムHRTFのFFT最適化と分割リバーブ

- 通常のリアルタイムエンジンおよび先行生成Workerで、HRTFのモノラル入力は実数FFT（N/2点の複素FFT＋スペクトル復元）を使用します。左右の複素スペクトルを一つに合成し、N点の複素逆FFTの実部を左、虚部を右として取り出します。
- 対応ブラウザではWASM SIMD（f64x2）でFFTバタフライと複素乗算を2並列処理します。非対応ブラウザは実数FFT＋左右統合のスカラー版に自動で戻ります。HRTFフィルター長、サンプルレート、同時発音数、定位設定の変更はありません。演算順序変更による浮動小数点の丸め誤差はあります。
- `?view=sky&debug=1` で通常の最適化版。ログの `last.dspAlgorithm` は `real-packed-simd` または `real-packed-scalar` です。`&dsp=scalar` はSIMDのみを無効化、`&dsp=reference` は従来の3回FFTのWASM経路、`&dsp=js` は従来のJS経路で比較できます。
- `?view=sky&debug=1&splitReverb=1` では、従来のフルIRを32,768サンプル（48kHzで約683ms）で分割し、先頭側をネイティブConvolverNodeに、残りを専用Workerの8,192サンプルの分割畳み込みへ送ります。元IR全体の正規化係数を両区間に適用します。後期残響だけを元々のIR時刻までバッファし、直接音・HRTF・初期反射には先行生成による遅延を加えません。
- 分割リバーブは実機検証前の試験オプションです。無指定は元のフルIRのConvolverNode。対応しない端末や初期化失敗時もネイティブに戻ります。IRが短い場合は分割しません。Workerが遅れた場合は該当する後期残響ブロックだけを破棄し、可能な範囲でフェードして直接音を止めません。バックグラウンドのWorker停止による後期残響欠落には注意してください。
- 分割リバーブのログは `reverb.processing`（`split` / `native`）、`reverb.late` の `misses`（未着ブロック）、`dropped`（入力転送枯渇）、`stale`（期限切れ）、`maxWorkerMs`（Worker側の最大処理時間）を確認します。Telescope Modeと同時に有効にできます。`buffered=1` では元々Workerで全リバーブを行うため分割オプションは無視します。

### Androidの自動エンジン切り替え（過去の検証方式・本番では無効）

- Androidの通常URLでは、Sound Mode（コンパス・Telescope無効）は約5秒の先行生成、Compass / Telescope Mode（センサー有効）はリアルタイム実数FFT・左右統合・SIMDと分割リバーブを使用します。
- 再生中にタブを隠すとCompass/Telescopeを解除し、Sound Modeへ移行します。復帰後もSound Modeを維持します。切替時は同じAudioContextとマスター音量を使用し、先行生成側のPCMが準備されるまで旧エンジンを維持した上で、AudioWorklet内で350msのクロスフェードを行います。音源の割り当て・再生位置はエンジン間で共有しないため、切替で音景が変わる場合があります。
- センサーを頻繁に切り替えてもネットワーク再取得しないよう、両方のエンジンにデコード済みPCMとHRTFを保持します。通常は一方のみ生成します。待機中のリアルタイムDSPは実行しません。音源メモリは増えるため低メモリ端末での計測が必要です。
- Android以外の通常URLではmainブランチ（1ce0776）の従来音声経路を使います。元のAudioContext設定・128サンプルDSP・FFT・ConvolverNodeを維持するため、`background-main-*.js` に既存の音声実装を隔離しました。
- `?view=sky&debug=1` の Audio engine 選択で Auto / Main / Buffered / Realtime SIMD + split reverb / Realtime SIMD + native reverb を比較できます。AndroidのAutoからBuffered/Realtimeへの切替はその場で実行し、別のAudioContext設定が必要な切替は再読み込み後にSound Modeを開始します。
- デバッグコピーでは `requestedEngine`, `activeEngine`, `pendingEngine`, `engineSwitches`, `engineFailure` で自動切替状況を確認できます。WorkerがOSによって完全停止された場合の先読み継続は保証されません。

### Android motion-buffered engine（約256ms・デバッグ比較用）

比較用のmotionエンジンは短いPCMキュー（48kHzでは1536フレーム×8、最大256ms、開始時192ms）を使用します。WorkerでSIMD HRTFを計算し、dry/wetを転送、再生WorkletではPCMの取り出しと表示状態の時刻付けだけを行います。初期反射／後期残響の分離方式を維持します。PCMに姿勢・方位・軌道時刻・メーターを付け、実際の出力クロック（getOutputTimestamp、未対応時は出力レイテンシ推定）で表示することで、先読み生成時点のメーターが未来の音を表示しないようにします。キュー枯渇時は未来の姿勢へ進めません。出力機器のレイテンシは別途発生します。

- Auto: `?view=sky&debug=1`（現在はAndroidの全モードでRealtime SIMD + split reverb、1664サンプル）。
- 短い先読み固定: `?view=sky&debug=1&audioEngine=motion`。
- リアルタイム比較: `?view=sky&debug=1&audioEngine=realtime`。
- `buffer.underruns` / `buffer.bufferedSeconds` / `buffer.minimumBufferedSeconds` / `producer.maxChunkMs` / `motionSync.maxStateStalenessMs` を確認。
- 3種類のエンジンを初期化するので待機メモリは増加する。非Androidの通常動作は従来のmain方式のまま。
## PCMストリーミング比較（独立PR、全OS共通）

以下は旧チャンクストリーミング方式の説明です（現在はデバッグ比較用）。通常の音声エンジンのHRTF、128サンプルDSP、IR・ConvolverNode、軌道計算、音量と衛星表示の連動はmainと同じです。
`?view=sky&debug=1&pcm=stream` は旧PCMストリーミング、`?view=sky&debug=1&pcm=memory` は従来の全音源RAM展開方式です。明示的な旧来の `engine=legacy` モードは変更していません。

初回のみ、48kHz mono Float32 PCMに1ファイルずつデコードし、1秒単位でIndexedDBに保存します。
全音源の冒頭1秒（短い音源は全長）をメモリに確保し、稼働中の再生位置ごとに4秒先と0.25秒後方を保持します。
終了・退場・Remap・停止で不要なチャンクは順次解放します。重複再生の複数の再生位置にも対応します。
音源更新時にはSHA-256の変化で別キャッシュにします。古い同一サイトパスの音源は7日経過後の起動時に整理します。
信頼されたmainの旧プレビュー生成器がまだハッシュのサイドカーを出力しない場合、FLACを取得して内容をハッシュします（キャッシュヒット時は再デコード不要）。
IndexedDBやWorker初期化が不可の場合は従来のメモリ方式にフォールバックし、診断に理由を表示します。

### 確認項目
- 初回のキャッシュ保存、再訪時のキャッシュヒット、音源差し替え
- Sound Mode、Compass Mode、Telescope Modeで連続再生・Remap・停止再開
- 音源の区間境界でクリックがないこと、音と衛星表示の同期
- iOS、macOS、Androidのフォアグラウンドと画面ロック/バックグラウンド再生
- レポートの `pcmMode`、`pcmCache`、`last.pcm.pcmBytes`、`peakPcmBytes`、`missingSourceFrames`、`readErrors`

AudioWorkletはストレージを直接読み込めないため、専用WorkerとMessagePortで通信します。
OS/ブラウザがバックグラウンドWorkerを停止した場合、先読み分を消費後に音源が欠落し得ます（カウントし、フェード処理で急峻な波形変化を抑えます）。
RAM方式と比較し、実機で同じバックグラウンド継続性が得られるかを確認してください。
`pcmBytes` はWorklet内に保持しているPCMのバイト数で、ブラウザ全体の実測メモリではありません。
CPU、OSの音声出力、ストレージ内部使用量は別の指標です。

### 自動テスト
```sh
node --test tests/pcm-stream.test.cjs
python -m unittest discover -s tests -p 'test_pcm_manifest.py'
SATELLITONE_CHROMIUM=/path/to/chromium node --test tests/pcm-browser.test.cjs
```
最後のテストはPlaywrightとChromiumを用意した環境で実行します。

### PR #17 への統合（Android・過去の自動切替検証）
Androidの自動モードでは、Sound Mode・バックグラウンドは長い先読み、Compass/Telescopeは256msの短い先読み（再生時刻に合わせた描画）、リアルタイムは緊急フォールバックです。
全エンジンで同じIndexedDBを利用し、未稼働の先読みエンジンにはPCMを送らず、稼働中にだけチャンクを取得します。
先読み生成ワーカーは必要なPCMが未到着なら待機し、未読込部分を無音として先行生成しません。新規音源は冒頭が到着してから発音します。
リアルタイム待機エンジンには音源の冒頭と追加最大16MiBの完全な音源を確保します。OSがWorkerを停止した際の自律フォールバックではこの予備音源を優先するため、通常再生と音源構成が異なる場合があります。
診断には `pcmStages`、`pcmResidentBytes`、`producer.streamWaits`、`last.pcm.delayedStarts`（冒頭待ちが発生したDSPブロック数）を追加しました。
`pcm=memory` は比較テスト専用で、Android自動切替では旧PR #17のように複数エンジンへ全PCMを保持します。
OSによるAudioContext自体の停止はこの変更だけで防げるとは限りません。

### 音声出力経路の切り分け
`?outputTest=1` は衛星データ・描画・音源キャッシュ・空間処理なしの220Hz低音量テストです。Native oscillator / Native looped PCM / AudioWorklet oscillator / 約256msまたは約5秒のWorker PCMを同一端末で比較します。Nativeの2方式にAudioWorkletは接続しません。
本体の `?view=sky&debug=1&audioEngine=buffered&radar=off&reverb=off&outputProbe=1` は本体の描画・リバーブを切り、最終出力の診断を追加する比較用です。outputProbeはデバッグ時のみ有効で、実際のWeb Audio出力前のフレーム連続性と呼び出し間隔を測ります。壁時計の間隔はバッチ処理でも長くなるため、ネイティブ音声デバイスのアンダーラン回数とは区別してください。

### Realtime SIMD: 内部DSPブロックの分散処理
実機で音切れが解消した1664サンプル方式をAndroidの本番既定値に採用します。通常URL・デバッグAutoのSound / Compass / Telescope・バックグラウンドで同じリアルタイムエンジンを使用します。バックグラウンド移行時にはセンサーを解除してSound Modeに戻りますが、エンジンを切り替えず再生を続けます。非Androidの通常音声経路はPR #18のmain方式を維持します。
比較用 `&realtimeBlock=640` または `&realtimeBlock=1664` はブラウザのrender quantumとは独立して内部DSPブロックを大きくします。FFTはそれぞれ1024/2048点（48kHz）、KU100の384サンプルのIRは維持します。
内部ブロック1個分の追加遅延（13.3/34.7ms）で、音声スレッド内の各コールバックに衛星ごとのFFTを分散し、完全なミックスだけを再生します。Workerによる数秒の先読み方式ではありません。Androidは1664を既定とし、デバッグで `&realtimeBlock=128` を指定すると128サンプル方式との比較ができます。明示的なBuffered/Motionの検証URLも引き続き利用できます。
ログの `staggeredDSP`、`internalLatencyMs`、`maxVoicesPerSlice`、`staggeredBlocks`、`staggeredSlices` と `renderMeanMs`、`renderMaxMs`、`overBudget` を比較します。
同一内部ブロックの従来レンダラーと1ブロック遅延後の4ch（dry/wet stereo）をビット一致で検証しています。動的HRTFの更新粒度は内部ブロックに従うため128方式との時間変化の完全な一致までは保証しません。実機の聴感、位置更新やOSの音声デッドラインは別途検証が必要です。

### 音源単位のオンデマンドPCM常駐（通常のリアルタイム再生）
- Mac/iOS等のMainおよびAndroidのRealtime SIMD（1664サンプル）で既定値に採用。HRTF・IR・サンプルレート・DSPブロック・位置更新は変更しません。Buffered/Motionと旧Adaptive検証のチャンク方式は維持します。
- 初回に作成したIndexedDBキャッシュと既存のリビジョンを再利用します。Workletの初期化時は全音源のメタデータのみ送信します。
- 衛星に音源を割り当てた時点でWorkerが全チャンクを検証し、連続したFloat32Arrayに組み立てて1回だけ転送します。同時に最大2ファイル、未着のファイルは再生予定時刻順に読み込みます。
- ランダムな発音待ち時間を利用し、データ到着前には発音しません。予定時刻を過ぎた場合はその音源のみ開始が遅れ、他の再生は継続します。読み込み失敗は1秒後に再試行します。
- 発音済みの音源は繰り返し再生を含め最後の参照がなくなるまで全PCMを保持します。退場時のフェードアウト完了・Remap・停止で不要になったPCMの参照を解除します（物理メモリの回収時期はGCに依存）。不要になった遅延応答は保存しません。
- Remap直後は新規音源の準備状況により発音開始が遅れる場合があります。バックグラウンドでWorker自体が停止した場合、既存の常駐音源は再生可能ですが、新規ファイルの開始はWorkerの復帰を待ちます。
- 比較: `?view=sky&debug=1`（resident）、`?view=sky&debug=1&pcm=stream`（旧方式）、`?view=sky&debug=1&pcm=memory`（全音源常駐）。`audioEngine=main` や `audioEngine=realtime` を併用できます。
- 診断: `last.pcm.mode=resident`、`residentFiles`、`pendingFiles`、`inFlightFiles`、`loadedFiles`、`pcmBytes`、`peakPcmBytes`、`readErrors`、`delayedStarts`（発音待ちブロック数）。実際に発音を開始した後はチャンク欠落が発生しません。PCMバイト数はWorklet内のみで、Workerの組み立て中のバッファやブラウザ全体のメモリは含みません。
- 検証: `node --test tests/pcm-resident.test.cjs tests/pcm-stream.test.cjs tests/preload.test.cjs`。48kHz/44.1kHzと128/1664サンプルのDSP比較、事前待機、参照カウント、遅延応答、エラー再試行を確認します。Chromium統合テストは `SATELLITONE_CHROMIUM=/path/to/chromium node --test tests/pcm-browser.test.cjs`。
