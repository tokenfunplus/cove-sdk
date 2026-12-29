import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';

@JS('CoveBridge.onRun')
external void _onRun(JSFunction handler);

@JS('CoveBridge.call')
external void _call(JSString method, JSString argsJson, JSFunction done);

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
  _call(
    method.toJS,
    jsonEncode(args).toJS,
    ((JSString result, JSString error) => done(
      result.toDart,
      error.toDart,
    )).toJS,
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
        failure.message.toJS,
        failure.code.toJS,
      );
    }
  }

  _onRun(start.toJS);
}

/// Returns a decoded SDK value, including null when a picker is cancelled.
Future<Object?> callAsync(String method, List<Object?> args) async {
  final pending = Completer<String>();
  _call(
    method.toJS,
    jsonEncode(args).toJS,
    ((JSString result, JSString error, JSString? code) {
      if (error.toDart.isEmpty) {
        pending.complete(result.toDart);
      } else {
        pending.completeError(
          RequestException(code?.toDart ?? 'request_failed', error.toDart),
        );
      }
    }).toJS,
  );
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
