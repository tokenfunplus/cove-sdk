import 'cove.dart' as cove;

void main() {
  cove.onRunAsync((text) async {
    if (text == 'model') return await cove.generateAsync(text);
    return await cove.queryAsync('SELECT ? AS message', [text]);
  });
}
