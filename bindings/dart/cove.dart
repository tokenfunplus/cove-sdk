import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';

@JS('CoveBridge.onRun')
external void _onRun(JSFunction handler);

@JS('CoveBridge.call')
external void _call(JSString method, JSString argsJson, JSFunction done);

@JS('CoveBridge.registerAction')
external void _registerAction(JSString name, JSFunction handler);

@JS('CoveBridge.onContextChange')
external JSNumber _onContextChange(JSFunction handler);

@JS('CoveBridge.offContextChange')
external void _offContextChange(JSNumber subscription);

@JS('CoveBridge.finish')
external void _finish(JSString resultJson, JSString errorText);

typedef Callback = void Function(String resultJson, String errorText);

void onRun(void Function(String) handler) {
  _onRun(((JSString text) => handler(text.toDart)).toJS);
}

void finish(String resultJson, String errorText) {
  _finish(resultJson.toJS, errorText.toJS);
}

/// Pass the SDK method's positional arguments as a JSON-encodable list.
void call(String method, List<Object?> args, Callback done) {
  _request(
    method,
    args,
    (result, failure) => done(result, failure?.message ?? ''),
  );
}

void query(String sql, List<Object?> params, Callback done) {
  call('sql.query', [sql, params], done);
}

void generate(String prompt, Callback done) {
  call('ai.generate', [prompt], done);
}

final class RequestException implements Exception {
  final String code;
  final String message;
  const RequestException(this.code, this.message);

  @override
  String toString() => message;
}

/// Return a JSON-encodable result. Errors end this run and allow another input.
void onRunAsync(Future<Object?> Function(String) handler) {
  _onRun(_asyncHandler(handler));
}

/// A reviewed selection accompanies edits to a live Chat reply.
void registerAction(
  String name,
  Future<Map<String, Object?>> Function(
    Map<String, Object?> input,
    Map<String, Object?>? reviewed,
  )
  handler,
) {
  _registerAction(
    name.toJS,
    _asyncHandler((encoded) {
      final args = jsonDecode(encoded) as List<Object?>;
      return handler(
        args[0] as Map<String, Object?>,
        args[1] as Map<String, Object?>?,
      );
    }),
  );
}

/// Deliver the initial context synchronously and return a subscription ID.
int onContextChange(void Function(Map<String, Object?> context) handler) {
  void notify(JSString json) =>
      handler(jsonDecode(json.toDart) as Map<String, Object?>);
  return _onContextChange(notify.toJS).toDartInt;
}

void offContextChange(int subscription) => _offContextChange(subscription.toJS);

JSFunction _asyncHandler(Future<Object?> Function(String) handler) {
  void start(JSString input, JSFunction complete) async {
    try {
      final json = jsonEncode(await handler(input.toDart));
      complete.callAsFunction(null, json.toJS, ''.toJS, ''.toJS);
    } catch (error) {
      final failure = error is RequestException
          ? error
          : const RequestException('callback_failed', 'App request failed.');
      complete.callAsFunction(
        null,
        ''.toJS,
        (failure.message.isEmpty ? 'App request failed.' : failure.message)
            .toJS,
        (failure.code.isEmpty ? 'callback_failed' : failure.code).toJS,
      );
    }
  }

  return start.toJS;
}

void _request(
  String method,
  List<Object?> args,
  void Function(String result, RequestException? failure) done,
) {
  _call(
    method.toJS,
    jsonEncode(args).toJS,
    ((JSString result, JSString error, JSString? code) {
      final message = error.toDart;
      final reason = code?.toDart ?? '';
      if (message.isEmpty && reason.isEmpty) {
        done(result.toDart, null);
      } else {
        done(
          '',
          RequestException(
            reason.isEmpty ? 'request_failed' : reason,
            message.isEmpty ? 'Cove request failed.' : message,
          ),
        );
      }
    }).toJS,
  );
}

/// Returns a decoded SDK value, including null when a picker is cancelled.
Future<Object?> callAsync(String method, List<Object?> args) async {
  final pending = Completer<String>();
  _request(method, args, (result, failure) {
    if (failure != null) {
      pending.completeError(failure);
    } else {
      pending.complete(result);
    }
  });
  return jsonDecode(await pending.future);
}

Future<String> generateAsync(String prompt) async =>
    await callAsync('ai.generate', [prompt]) as String;

Future<List<Map<String, Object?>>> queryAsync(
  String sql,
  List<Object?> params,
) async {
  final rows = await callAsync('sql.query', [sql, params]) as List;
  return rows.cast<Map<String, Object?>>();
}

typedef TextFile = ({String name, String text});
typedef Image = ({String mimeType, String dataUrl, int width, int height});

Future<TextFile?> openFile() async {
  final file = await callAsync('files.open', []) as Map<String, Object?>?;
  if (file == null) return null;
  return (name: file['name'] as String, text: file['text'] as String);
}

Future<Image?> generateImage(String prompt) async {
  final image = await callAsync('images.generate', [
    {'prompt': prompt},
  ]) as Map<String, Object?>?;
  if (image == null) return null;
  return (
    mimeType: image['mimeType'] as String,
    dataUrl: image['dataUrl'] as String,
    width: image['width'] as int,
    height: image['height'] as int,
  );
}

Future<bool> speak(String text, String language) async {
  final result = await callAsync('speech.speak', [
    {'text': text, 'language': language},
  ]) as Map<String, Object?>?;
  return result?['started'] == true;
}

// Generated by bindings/generate.mjs from js/src/contract.ts.
Future<Object?> localOrient([Map<String, Object?>? options]) =>
    callAsync('local.orient', [options]);

Future<Object?> localUnwarp([Map<String, Object?>? options]) =>
    callAsync('local.unwarp', [options]);

Future<Object?> localLayout([Map<String, Object?>? options]) =>
    callAsync('local.layout', [options]);

Future<Object?> localTable([Map<String, Object?>? options]) =>
    callAsync('local.table', [options]);

Future<Object?> localCutout([Map<String, Object?>? options]) =>
    callAsync('local.cutout', [options]);

Future<Object?> localDepth([Map<String, Object?>? options]) =>
    callAsync('local.depth', [options]);

Future<Object?> localEmbed([Map<String, Object?>? options]) =>
    callAsync('local.embed', [options]);

Future<Object?> localDenoise([Map<String, Object?>? options]) =>
    callAsync('local.denoise', [options]);

Future<Object?> localSegments([Map<String, Object?>? options]) =>
    callAsync('local.segments', [options]);

Future<Object?> localRerank(Map<String, Object?> options) =>
    callAsync('local.rerank', [options]);

Future<Object?> version() =>
    callAsync('version', []);

Future<Object?> sdkVersion() =>
    callAsync('sdkVersion', []);

Future<Object?> supports(String method) =>
    callAsync('supports', [method]);

Future<Object?> browserTabsList() =>
    callAsync('browser.tabs.list', []);

Future<Object?> browserTabsPrepare(Map<String, Object?> options) =>
    callAsync('browser.tabs.prepare', [options]);

Future<Object?> browserTabsCommit(Map<String, Object?> options) =>
    callAsync('browser.tabs.commit', [options]);

Future<Object?> browserOpenSource(Map<String, Object?> source) =>
    callAsync('browser.openSource', [source]);

Future<Object?> browserRequestSession(Map<String, Object?> options) =>
    callAsync('browser.requestSession', [options]);

Future<Object?> browserPick(String id) =>
    callAsync('browser.pick', [id]);

Future<Object?> browserNextPage(String id) =>
    callAsync('browser.nextPage', [id]);

Future<Object?> browserExtend(String id) =>
    callAsync('browser.extend', [id]);

Future<Object?> browserHighlight(String id, String? anchor) =>
    callAsync('browser.highlight', [id, anchor]);

Future<Object?> browserAnnotate(String id, List<Object?> marks) =>
    callAsync('browser.annotate', [id, marks]);

Future<Object?> browserLocate(String id, String anchor) =>
    callAsync('browser.locate', [id, anchor]);

Future<Object?> browserClose(String id) =>
    callAsync('browser.close', [id]);

Future<Object?> uiAcceptBrowserTable(String id) =>
    callAsync('ui.acceptBrowserTable', [id]);

Future<Object?> uiAcceptBrowserSelection(String id) =>
    callAsync('ui.acceptBrowserSelection', [id]);

Future<Object?> uiGetContext() =>
    callAsync('ui.getContext', []);

Future<Object?> uiOpenChromeSetup() =>
    callAsync('ui.openChromeSetup', []);

Future<Object?> uiRequestExpand() =>
    callAsync('ui.requestExpand', []);

Future<Object?> uiOpenPanel() =>
    callAsync('ui.openPanel', []);

Future<Object?> uiReviewContext() =>
    callAsync('ui.reviewContext', []);

Future<Object?> uiOpenPanelWithDraft(String text) =>
    callAsync('ui.openPanelWithDraft', [text]);

Future<Object?> uiSetInlineHeight(num height) =>
    callAsync('ui.setInlineHeight', [height]);

Future<Object?> uiConfirm(Map<String, Object?> options) =>
    callAsync('ui.confirm', [options]);

Future<Object?> uiToast(String message) =>
    callAsync('ui.toast', [message]);

Future<Object?> healthReceive() =>
    callAsync('health.receive', []);

Future<Object?> webReadPage(Map<String, Object?> options) =>
    callAsync('web.readPage', [options]);

Future<Object?> mediaUsage() =>
    callAsync('media.usage', []);

Future<Object?> mediaPut(Map<String, Object?> options) =>
    callAsync('media.put', [options]);

Future<Object?> mediaGet(Map<String, Object?> options) =>
    callAsync('media.get', [options]);

Future<Object?> mediaRemove(Map<String, Object?> options) =>
    callAsync('media.remove', [options]);

Future<Object?> mediaSupportsExport(String mimeType) =>
    callAsync('media.supportsExport', [mimeType]);

Future<Object?> mediaExport(Map<String, Object?> options) =>
    callAsync('media.export', [options]);

Future<Object?> audioOpen() =>
    callAsync('audio.open', []);

Future<Object?> audioSave(Map<String, Object?> options) =>
    callAsync('audio.save', [options]);

Future<Object?> filesOpen() =>
    callAsync('files.open', []);

Future<Object?> filesSave(Map<String, Object?> options) =>
    callAsync('files.save', [options]);

Future<Object?> cameraCapture([Map<String, Object?>? options]) =>
    callAsync('camera.capture', [options]);

Future<Object?> imagesRecognize(Map<String, Object?> options) =>
    callAsync('images.recognize', [options]);

Future<Object?> imagesGenerate(Map<String, Object?> options) =>
    callAsync('images.generate', [options]);

Future<Object?> imagesGeneratePixel(Map<String, Object?> options) =>
    callAsync('images.generatePixel', [options]);

Future<Object?> imagesClearPixelModel() =>
    callAsync('images.clearPixelModel', []);

Future<Object?> imagesExtractText([Map<String, Object?>? options]) =>
    callAsync('images.extractText', [options]);

Future<Object?> imagesRemoveBackground() =>
    callAsync('images.removeBackground', []);

Future<Object?> speechSpeak(Map<String, Object?> options) =>
    callAsync('speech.speak', [options]);

Future<Object?> speechRead(Map<String, Object?> options) =>
    callAsync('speech.read', [options]);

Future<Object?> speechSetAutoplay(Map<String, Object?> options) =>
    callAsync('speech.setAutoplay', [options]);

Future<Object?> speechRecord([Map<String, Object?>? options]) =>
    callAsync('speech.record', [options]);

Future<Object?> speechStopRecording() =>
    callAsync('speech.stopRecording', []);

Future<Object?> speechEndCall() =>
    callAsync('speech.endCall', []);

Future<Object?> speechStop() =>
    callAsync('speech.stop', []);

Future<Object?> speechTranscribe() =>
    callAsync('speech.transcribe', []);

Future<Object?> sqlDataVersion() =>
    callAsync('sql.dataVersion', []);

Future<Object?> sqlQuery(String sql, [List<Object?>? params]) =>
    callAsync('sql.query', [sql, params]);

Future<Object?> sqlExecute(String sql, [List<Object?>? params]) =>
    callAsync('sql.execute', [sql, params]);

Future<Object?> sqlTransaction(List<Object?> statements) =>
    callAsync('sql.transaction', [statements]);

Future<Object?> sqlMigrate(List<Object?> steps) =>
    callAsync('sql.migrate', [steps]);

Future<Object?> aiGenerate(String prompt, [Map<String, Object?>? options]) =>
    callAsync('ai.generate', [prompt, options]);

Future<Object?> aiGenerateLocal(String prompt) =>
    callAsync('ai.generateLocal', [prompt]);

Future<Object?> aiCancel() =>
    callAsync('ai.cancel', []);

Future<Object?> chatAddToDraft(String text) =>
    callAsync('chat.addToDraft', [text]);

Future<Object?> chatUpdateReply(String text, [String? label, Map<String, Object?>? options]) =>
    callAsync('chat.updateReply', [text, label, options]);

Future<Object?> actionsThumbnailLimits() =>
    callAsync('actions.thumbnailLimits', []);
