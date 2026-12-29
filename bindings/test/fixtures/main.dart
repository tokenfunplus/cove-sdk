import 'cove.dart' as cove;

void main() {
  var events = 0;
  late int subscription;
  cove.onRunAsync((text) async {
    if (text == 'subscribe') {
      cove.registerAction('echo', (input, reviewed) async {
        await cove.sdkVersion();
        return {'text': await cove.sqlDataVersion()};
      });
      subscription = cove.onContextChange((context) => events++);
      return true;
    }
    if (text == 'events') return events;
    if (text == 'unsubscribe') {
      cove.offContextChange(subscription);
      return true;
    }
    if (text == 'model') return await cove.generateAsync(text);
    return await cove.queryAsync('SELECT ? AS message', [text]);
  });
}
