// Attaches (1) or detaches (0) a booted Simulator's hardware keyboard, as the Simulator's I/O menu does, with no window:
//   keyboard <udid> 0
// Booted by simctl a Simulator has one attached, and then no field brings the on-screen keyboard: a field that opens
// too late for iOS looks right there and is dead on a real iPhone. A boot attaches it again.
#import <Foundation/Foundation.h>
#import <objc/message.h>

int main(int count, char **args) {
  @autoreleasepool {
    if (count != 4) { fprintf(stderr, "keyboard <udid> 0|1 <developer dir>\n"); return 2; }
    [[NSBundle bundleWithPath:@"/Library/Developer/PrivateFrameworks/CoreSimulator.framework"] load];
    NSError *error = nil;
    id context = ((id(*)(id, SEL, id, NSError **))objc_msgSend)(NSClassFromString(@"SimServiceContext"),
        NSSelectorFromString(@"sharedServiceContextForDeveloperDir:error:"), @(args[3]), &error);
    id set = ((id(*)(id, SEL, NSError **))objc_msgSend)(context, NSSelectorFromString(@"defaultDeviceSetWithError:"), &error);
    SEL change = NSSelectorFromString(@"setHardwareKeyboardEnabled:keyboardType:error:");
    for (id device in [set valueForKey:@"devices"]) {
      if (![[[device valueForKey:@"UDID"] UUIDString] isEqual:@(args[1])] || ![device respondsToSelector:change]) continue;
      if (((BOOL(*)(id, SEL, BOOL, unsigned char, NSError **))objc_msgSend)(device, change, atoi(args[2]), 0, &error)) return 0;
    }
    fprintf(stderr, "the Simulator's keyboard did not change: %s\n", error.localizedDescription.UTF8String ?: "no such device");
    return 1;
  }
}
