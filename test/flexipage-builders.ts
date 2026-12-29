export const page = (body: string, template = "recordHomeTemplateDesktop") =>
  `<FlexiPage><masterLabel>Contact Record Page</masterLabel><type>RecordPage</type><sobjectType>Contact</sobjectType><template><name>${template}</name></template>${body}</FlexiPage>`;
export const region = (name: string, type: string, items: string, mode = "Replace") =>
  `<flexiPageRegions><name>${name}</name><type>${type}</type><mode>${mode}</mode>${items}</flexiPageRegions>`;
export const component = (name: string, properties = "") =>
  `<itemInstances><componentInstance><componentName>${name}</componentName>${properties}</componentInstance></itemInstances>`;
